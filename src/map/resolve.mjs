// DeNest engine, server side only: resolves structural facts into a graph of units (functions, methods,
// routes, tool handlers) and the connections between them. Every edge carries its call site and confidence.
import { posix } from 'node:path';

const anonymous = name => name === '<anonymous>' || name === '<anonymous class>' || name.startsWith('callback for ');
const callable = kind => kind === 'function' || kind === 'method';
// Names too common to resolve by uniqueness: built-in collection, string, promise and I/O methods.
const commonNames = new Set(('map filter forEach reduce some every find findIndex findLast includes push pop shift unshift slice splice join split '+
  'replace replaceAll match matchAll test exec trim trimStart trimEnd toLowerCase toUpperCase startsWith endsWith has get set add delete clear keys values '+
  'entries then catch finally sort concat indexOf lastIndexOf at padStart padEnd toString toFixed fill reverse apply call bind parse stringify log warn '+
  'error info debug assign freeze create from of isArray min max floor ceil round abs random now prepare run all close open read write end on once off '+
  'emit send json text status update remove resolve reject next return throw flat flatMap localeCompare charAt codePointAt normalize repeat '+
  'getItem setItem removeItem querySelector querySelectorAll append appendChild prepend replaceChildren setAttribute getAttribute addEventListener '+
  'removeEventListener focus blur click submit preventDefault stopPropagation dispatchEvent contains closest observe disconnect abort listen connect '+
  'digest update encode decode toISOString getTime valueOf hasOwn writeHead setHeader on once pipe destroy unref ref setTimeout clearTimeout '+
  'stat readFile writeFile mkdir rename rm readdir lstat realpath spawn kill exit length size default constructor '+
  'createElement postMessage getBoundingClientRect findLastIndex '+
  // Python and PyTorch methods every object has: never matched to a project function by name alone.
  'to cuda cpu eval train half float double detach clone numpy item view reshape permute chunk repeat expand unsqueeze squeeze flatten '+
  'transpose contiguous sum mean std append extend items copy format strip lower upper zero_grad backward step state_dict load_state_dict '+
  'parameters named_parameters modules children register_buffer apply requires_grad_ __init__ __call__ forward').split(' '));
const globalReceivers = new Set(['Object','JSON','Math','Array','Promise','console','process','Buffer','Date','Number','String','Reflect','Symbol',
  'URL','URLSearchParams','Error','Intl','crypto','performance','AbortSignal','document','window','globalThis','navigator','location',
  'localStorage','sessionStorage','Set','Map','WeakMap','RegExp','BigInt','Atomics','structuredClone','z','assert']);
const queueValues = /^(?:write|check) (?:\S+\.)?(?:status|state|phase) (queued|pending|ready)$/;

function routeRegex(pattern) {
  const path = pattern.replace(/^[A-Z]+ /, '');
  const source = path.split('*').map(part => part.replace(/[.+?^${}[\]\\]/g, '\\$&')).join('[^/]+');
  try { return new RegExp('^' + source + '$'); } catch { return null; }
}

// told: facts a coding agent or the developer gave about what a place in the code runs, when the code alone does not
// say (or DeNest got it wrong): [{ id, in: unit, place, runs: [{ key?, unit }], by?, from, checked }]. A told fact
// replaces what was read from the code for that place. One whose code is gone is left out and listed as stale.
export function buildGraph(files, told = []) {
  const units = new Map(), edges = new Map(), incoming = new Map();
  const perFile = new Map(), functionsByName = new Map(), toolUnits = new Map(), routeUnits = [], checks = new Map(), writes = new Map();
  const addUnit = unit => { units.set(unit.id, unit); edges.set(unit.id, []); incoming.set(unit.id, []); return unit; };
  const registries = new Set(), pyModuleCache = new Map();

  // Pass 1: units per file.
  for (const facts of files.values()) {
    if (!facts.symbols?.length && !facts.refs?.length) continue;
    const symbols = facts.symbols ?? [], refs = facts.refs ?? [], path = facts.path;
    const info = { facts, path, unitOf: new Map(), top: new Map(), exports: new Map(), children: new Map(), routeBlocks: new Map(), imports: new Set(), moduleUnit: null };
    perFile.set(path, info);
    symbols.forEach(([kind, name, parent], index) => {
      if (!info.children.has(parent)) info.children.set(parent, []);
      info.children.get(parent).push(index);
      if (parent === -1 && !anonymous(name)) info.top.set(name, index);
    });
    const roots = new Map();
    for (const ref of refs) {
      if (ref[0] === 'handles' && typeof ref[4] === 'number') roots.set(ref[4], { entry: 'tool', label: 'tool ' + ref[2], name: ref[2] });
      if (ref[0] === 'route' && typeof ref[5] === 'number' && ref[5] >= 0) roots.set(ref[5], { entry: 'route', label: 'route ' + ref[2], name: ref[2] });
      if (ref[0] === 'exports' && typeof ref[2] === 'number') info.exports.set(String(ref[4] ?? symbols[ref[2]]?.[1]), ref[2]);
    }
    const seen = new Map();
    const qualified = index => {
      const names = [];
      for (let cursor = index; cursor >= 0; cursor = symbols[cursor][2]) {
        const [kind, name] = symbols[cursor];
        if (roots.has(cursor)) { names.unshift(roots.get(cursor).label); break; }
        if (!anonymous(name) && (callable(kind) || kind === 'class')) names.unshift(name);
      }
      return names.join('.');
    };
    symbols.forEach(([kind, name, , start, end], index) => {
      const root = roots.get(index);
      if (!root && (anonymous(name) || !(callable(kind) || kind === 'class'))) return;
      const qname = qualified(index), count = seen.get(qname) ?? 0;
      seen.set(qname, count + 1);
      const unit = addUnit({ id: `${path}::${qname}${count ? '#' + count : ''}`, name: root ? root.label : name, qname, kind: root ? root.entry : kind,
        path, start, end, symbol: index, ...(root ? { entry: root.entry, handoff: root.name } : {}) });
      info.unitOf.set(index, unit.id);
      if (root?.entry === 'tool') { if (!toolUnits.has(root.name)) toolUnits.set(root.name, []); toolUnits.get(root.name).push(unit.id); }
      if (root?.entry === 'route') routeUnits.push({ unit: unit.id, pattern: root.name, regex: routeRegex(root.name) });
      if (callable(kind) && !root && !anonymous(name)) {
        if (!functionsByName.has(name)) functionsByName.set(name, []);
        functionsByName.get(name).push(unit.id);
      }
    });
    // Routes written as if-blocks inside a request handler become their own units.
    for (const ref of refs) {
      if (ref[0] !== 'route' || (typeof ref[5] === 'number' && ref[5] >= 0)) continue;
      const owner = ownerSymbol(info, ref[1]);
      const ownerUnit = owner === -1 ? null : info.unitOf.get(owner);
      const unit = addUnit({ id: `${path}::route ${ref[2]}@${ref[3]}`, name: 'route ' + ref[2], qname: 'route ' + ref[2], kind: 'route', entry: 'route',
        path, start: ref[3], end: ref[4], handoff: ref[2], parentUnit: ownerUnit });
      routeUnits.push({ unit: unit.id, pattern: ref[2], regex: routeRegex(ref[2]) });
      const key = owner;
      if (!info.routeBlocks.has(key)) info.routeBlocks.set(key, []);
      info.routeBlocks.get(key).push({ start: ref[3], end: ref[4], unit: unit.id });
    }
    for (const blocks of info.routeBlocks.values()) blocks.sort((a, b) => (a.end - a.start) - (b.end - b.start));
    for (const ref of refs) if (ref[0] === 'registers' && typeof ref[2] === 'string') registries.add(ref[2]);
    for (const ref of refs) if (ref[0] === 'imports' && typeof ref[2] === 'string') {
      const file = resolveModule(path, ref[2].split('#')[0]);
      if (file) info.imports.add(file);
    }
  }

  function resolveModule(from, specifier) {
    if (specifier.startsWith('py:')) return pyModule(from, specifier.slice(3));
    if (!/^\.\.?\//.test(specifier)) return null;
    const base = posix.normalize(posix.join(posix.dirname(from), specifier)).replace(/\/$/, '');
    // TypeScript files import './store.js' and mean store.ts.
    const written = /\.[cm]?jsx?$/.test(base) ? [base.replace(/js(x?)$/, 'ts$1'), base.replace(/\.js$/, '.tsx')] : [];
    const ends = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.jsx', '.cjs'];
    for (const candidate of [base, ...written, ...ends.map(end => base + end), ...ends.map(end => base + '/index' + end)]) if (files.has(candidate)) return candidate;
    return null;
  }
  // A name a JavaScript or TypeScript file gives to others, followed through files that only pass it on (index.ts with
  // export * from './store'). index: its symbol; variable: an object kept under that name; rest: names after it.
  function jsLookup(path, chain, depth = 0) {
    const info = path && perFile.get(path), [first, ...rest] = chain;
    if (!info || !first || depth > 8) return null;
    const index = info.exports.get(first) ?? info.top.get(first);
    if (index !== undefined) return { info, index, rest };
    if (refsNamed(info, 'assign', first).some(ref => ref[1] === -1)) return { info, variable: first, rest };
    const passed = refsOf(info, 'imports').filter(ref => ref[4] !== undefined && typeof ref[2] === 'string' && /^\.\.?\//.test(ref[2]));
    for (const ref of [...passed.filter(item => item[4] === first), ...(first === 'default' ? [] : passed.filter(item => item[4] === '*'))]) {
      const [specifier, name] = ref[2].split('#');
      const found = jsLookup(resolveModule(path, specifier), name !== '*' ? [name, ...rest] : ref[4] === '*' ? chain : rest, depth + 1);
      if (found) return found;
    }
    return null;
  }
  // Of several files that could be meant, the one nearest the asking file: a repository can hold copies of a package.
  function sharedDepth(a, b) { const x = a.split('/'), y = b.split('/'); let i = 0; while (i < x.length - 1 && i < y.length - 1 && x[i] === y[i]) i++; return i; }
  function nearest(from, candidates) {
    if (candidates.length <= 1) return candidates[0] ?? null;
    return [...candidates].sort((a, b) => sharedDepth(from, b) - sharedDepth(from, a) || a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  }
  // A Python module path ('pkg.sub' or relative '..sub') as a file of the project: pkg/sub.py or pkg/sub/__init__.py,
  // looked up from the project root and from each folder above the importing file.
  function pyModule(from, module) {
    const key = posix.dirname(from) + '|' + module;
    if (!pyModuleCache.has(key)) pyModuleCache.set(key, findPyModule(from, module));
    return pyModuleCache.get(key);
  }
  function findPyModule(from, module) {
    const dots = /^\.*/.exec(module)[0].length, rel = module.slice(dots).split('.').filter(Boolean).join('/');
    let roots;
    if (dots) {
      let base = posix.dirname(from);
      for (let i = 1; i < dots; i++) base = posix.dirname(base);
      roots = [base === '.' ? '' : base];
    } else {
      roots = [''];
      for (let dir = posix.dirname(from); dir && dir !== '.'; dir = posix.dirname(dir)) roots.push(dir);
    }
    const found = new Set();
    for (const root of roots) {
      const base = [root, rel].filter(Boolean).join('/');
      for (const candidate of [base + '.py', (base ? base + '/' : '') + '__init__.py']) if (base && files.has(candidate)) found.add(candidate);
    }
    return nearest(from, [...found]);
  }
  function joinModule(module, parts) { return !parts.length ? module : /^\.+$/.test(module) ? module + parts.join('.') : module + '.' + parts.join('.'); }
  // A name reached through Python imports, 'py:pkg.module#Name.attr', followed through re-exports such as a
  // package __init__ that imports the name from a submodule.
  function pyLookup(fileInfo, chain, depth) {
    if (!fileInfo || !chain.length || depth > 6) return null;
    const [first, ...rest] = chain;
    const index = fileInfo.top.get(first);
    if (index !== undefined) return { info: fileInfo, index, rest };
    const imported = (fileInfo.facts.refs ?? []).find(ref => ref[0] === 'imports' && ref[4] === first && typeof ref[2] === 'string');
    if (!imported) return null;
    const next = imported[2] + (rest.length ? (imported[2].includes('#') ? '.' : '#') + rest.join('.') : '');
    return pyTarget(fileInfo, next, depth + 1);
  }
  function pyTarget(info, target, depth = 0) {
    if (depth > 6 || !target.startsWith('py:') || target.includes('()')) return null;
    const [module, names = ''] = target.slice(3).split('#');
    const chain = names.split('.').filter(Boolean);
    // 'pkg#sub.Name' can mean the submodule pkg.sub: try the longest module path that is a file.
    for (let split = chain.length - 1; split >= 0; split--) {
      const file = pyModule(info.path, joinModule(module, chain.slice(0, split)));
      const found = file && pyLookup(perFile.get(file), chain.slice(split), depth + 1);
      if (found) return found;
    }
    return null;
  }
  // What a 'py:' target is: a function or method unit, or a class (calling a class constructs it).
  function pyResolve(info, target) {
    const found = pyTarget(info, target);
    if (!found) return null;
    const kind = found.info.facts.symbols[found.index][0];
    if (kind === 'class') {
      const cls = { info: found.info, index: found.index };
      if (!found.rest.length) return { cls };
      const method = methodIn(cls, found.rest.at(-1));
      return method ? { unit: method } : null;
    }
    return !found.rest.length && found.info.unitOf.has(found.index) ? { unit: found.info.unitOf.get(found.index) } : null;
  }
  // Whether a 'py:' target points into this project at all (otherwise it is a library such as torch).
  const pyInternal = (info, target) => {
    const [module, names = ''] = target.slice(3).split('#');
    const chain = names.split('.').filter(Boolean);
    for (let split = chain.length; split >= 0; split--) if (pyModule(info.path, joinModule(module, chain.slice(0, split)))) return true;
    return false;
  };
  function ownerSymbol(info, index) {
    const symbols = info.facts.symbols ?? [];
    for (let cursor = index; cursor >= 0; cursor = symbols[cursor][2]) if (info.unitOf.has(cursor)) return cursor;
    return -1;
  }
  function moduleUnit(info) {
    info.moduleUnit ??= addUnit({ id: `${info.path}::<module>`, name: posix.basename(info.path), qname: '<module>', kind: 'module', path: info.path, start: 1, end: info.facts.lines }).id;
    return info.moduleUnit;
  }
  // The unit a fact belongs to: its nearest named function, or the innermost route block around its line.
  function unitAt(info, from, line) {
    const owner = ownerSymbol(info, from);
    const blocks = info.routeBlocks.get(owner) ?? [];
    const block = blocks.find(item => line >= item.start && line <= item.end);
    if (block) return block.unit;
    return owner === -1 ? moduleUnit(info) : info.unitOf.get(owner);
  }
  const classOf = (info, index) => {
    const symbols = info.facts.symbols ?? [];
    for (let cursor = index; cursor >= 0; cursor = symbols[cursor][2]) if (symbols[cursor][0] === 'class') return { info, index: cursor };
    return null;
  };
  function resolveClass(info, target, depth = 0) {
    if (!target || depth > 4) return null;
    if (target.startsWith('py:')) return pyResolve(info, target)?.cls ?? null;
    if (target.includes('#')) {
      const [specifier, member] = target.split('#');
      const found = jsLookup(specifier ? resolveModule(info.path, specifier) : info.path, member.split('.'));
      return found && found.index !== undefined && !found.rest.length && found.info.facts.symbols[found.index][0] === 'class' ? { info: found.info, index: found.index } : null;
    }
    const index = info.top.get(target);
    return index !== undefined && info.facts.symbols[index][0] === 'class' ? { info, index } : null;
  }
  function methodIn(cls, name, depth = 0) {
    if (!cls || depth > 6) return null;
    for (const child of cls.info.children.get(cls.index) ?? []) {
      const [kind, childName] = cls.info.facts.symbols[child];
      if (callable(kind) && childName === name && cls.info.unitOf.has(child)) return cls.info.unitOf.get(child);
    }
    const parent = (cls.info.facts.refs ?? []).find(ref => ref[0] === 'extends' && ref[1] === cls.index);
    return parent ? methodIn(resolveClass(cls.info, parent[2]), name, depth + 1) : null;
  }
  const parentClass = cls => { const parent = cls && refsOf(cls.info, 'extends').find(ref => ref[1] === cls.index); return parent ? resolveClass(cls.info, parent[2]) : null; };
  const className = cls => cls.info.facts.symbols[cls.index][1];
  // A class and the classes it extends, by name: what an isinstance check on it can match.
  function classNames(cls, depth = 0) {
    if (!cls || depth > 6) return [];
    const parents = (cls.info.facts.refs ?? []).filter(ref => ref[0] === 'extends' && ref[1] === cls.index && typeof ref[2] === 'string');
    return [className(cls), ...parents.flatMap(ref => { const parent = resolveClass(cls.info, ref[2]); return parent ? classNames(parent, depth + 1) : [ref[2].split(/[.#]/).at(-1)]; })];
  }
  // Every kind of object a type can be.
  const membersOf = type => !type ? [] : type.union ?? (type.items ? type.items.map(item => item.cls).filter(Boolean) : [type]);
  const typeKey = item => item.registry ? 'registry:' + item.registry : item.info.path + ':' + item.index;
  // Told facts, as entries of the place they are about: in the same class for a field, else in the same function.
  const stale = [];
  for (const fact of told) {
    const at = units.get(fact.in), info = at && at.symbol !== undefined && perFile.get(at.path), runs = fact.runs.filter(run => units.has(run.unit));
    if (!info || !runs.length) { stale.push(fact.id); continue; }
    if (runs.length < fact.runs.length) stale.push(fact.id);
    (info.told ??= []).push(...runs.map(run => ['holds', at.symbol, fact.place, at.start, [run.key ?? '', 'told:' + run.unit, fact.by ?? ''].join('|'), fact]));
  }
  const sameScope = (info, a, b, place) => place.startsWith('this.') ? classOf(info, a)?.index === classOf(info, b)?.index : a === b;
  const toldAt = (info, from, place) => (info.told ?? []).filter(ref => ref[2] === place && sameScope(info, ref[1], from, place));
  const heldCache = new Map(), insideOf = new Map();
  // Facts of one kind about one name, so a large file is not searched again for every question.
  const refsNamed = (info, kind, name) => {
    const key = kind + '>', byName = (info.byKind ??= new Map()).get(key) ?? new Map();
    if (!info.byKind.has(key)) {
      info.byKind.set(key, byName);
      for (const ref of refsOf(info, kind)) { if (!byName.has(ref[2])) byName.set(ref[2], []); byName.get(ref[2]).push(ref); }
    }
    return byName.get(name) ?? [];
  };
  const refsOf = (info, kind) => {
    const byKind = info.byKind ??= new Map();
    if (!byKind.has(kind)) {
      const own = (info.facts.refs ?? []).filter(ref => ref[0] === kind);
      byKind.set(kind, kind === 'holds' && info.told ? [...own.filter(ref => !toldAt(info, ref[1], ref[2]).length), ...info.told] : own);
    }
    return byKind.get(kind);
  };
  // What a list or dictionary holds, from where it is filled: one item per key and kind of object, in code order.
  // by: the names that decide what goes in or which item is taken (cfg.type). Null when nothing in it is project code.
  function heldItems(sites, depth) {
    const items = [], by = new Set(), keyedBy = new Set(), seen = new Set();
    let project = false, unknown = false, fact = null;
    const add = item => {
      const key = [item.key ?? '', item.cls ? typeKey(item.cls) : item.unit ?? item.library + '.' + item.name, item.ready ? 1 : 0].join('|');
      if (seen.has(key)) return;
      seen.add(key); items.push(item);
      if (item.cls || item.unit) project = true;
    };
    for (const { info, ref } of sites) {
      const [held, spec, decided] = String(ref[4] ?? '').split('|'), key = held || undefined;
      if (decided) (spec.startsWith('told:') ? by : keyedBy).add(decided);
      if (spec.startsWith('told:')) {
        const unit = units.get(spec.slice(5));
        fact = ref[5];
        // Head.forward said of an object means the object is a Head.
        const owner = unit.kind === 'method' && ['forward', '__call__'].includes(unit.name) ? classOf(perFile.get(unit.path), unit.symbol) : null;
        if (owner) { add({ key, cls: owner }); continue; }
        // A class kept in a constant is made into an object when called; one kept on an object already is one.
        if (unit.kind === 'class') add({ key, cls: { info: perFile.get(unit.path), index: unit.symbol }, ...(/^(?:py:[^#]*#)?[A-Z][A-Z0-9_]*$/.test(ref[2]) ? { ready: true } : {}) });
        else add({ key, unit: unit.id });
        continue;
      }
      if (spec.startsWith('ref:')) {
        // The class or function itself is kept: calling the item makes an object of it, or runs the function.
        const target = spec.slice(4);
        // An object made earlier in the same function (block = Block(); blocks.append(block)), not a class or function.
        if (refsNamed(info, 'assign', target).some(item => item[1] === ref[1])) { addValue(info, ref, 'var:' + target, key); continue; }
        const cls = resolveClass(info, target), found = cls ? null : resolveCall(info, ref[1], target, depth + 1);
        if (cls) add({ key, cls, ready: true }); else if (found?.to) add({ key, unit: found.to }); else unknown = true;
        continue;
      }
      addValue(info, ref, spec, key);
    }
    function addValue(info, ref, spec, key) {
      // A variable given in several branches (head = A() / head = B()) can be any of them.
      const specs = spec.startsWith('var:') ? refsNamed(info, 'assign', spec.slice(4)).filter(item => item[1] === ref[1]).map(item => item[4]) : [];
      for (const one of specs.length ? specs : [spec]) {
        const type = typeOf(one, info, ref[1], depth + 1);
        if (type?.items) { for (const item of type.items) add({ ...item, key: key ?? item.key }); for (const name of type.by ?? []) by.add(name); continue; }
        if (type?.registry) { by.add('config'); for (const cls of registryClasses(type.registry, info.path, 12)) add({ key, cls }); continue; }
        const members = membersOf(type);
        for (const cls of members) add({ key, cls });
        if (members.length) continue;
        const library = /^call:py:([^.#]+)[^#]*(?:#(.+))?$/.exec(one);
        if (library && !pyInternal(info, one.slice(5))) add({ key, library: library[1], name: (library[2] ?? library[1]).split('.').at(-1) });
        else unknown = true;
      }
    }
    // What picks the kind of object says more than what names its place.
    return project ? { items, by: [...(by.size ? by : keyedBy)], ...(unknown ? { open: true } : {}), ...(fact ? { told: { id: fact.id, from: fact.from, checked: !!fact.checked, evidence: fact.evidence ?? [] } } : {}) } : null;
  }
  // As a type: several different things, or simply the one kind of object when all items are the same.
  function heldType(sites, depth) {
    if (!sites.length || depth > 20) return null;
    // Worked out once per list or dictionary (its first entry stands for it); null meanwhile guards against cycles.
    const first = sites[0].ref;
    if (heldCache.has(first)) return heldCache.get(first);
    heldCache.set(first, null);
    const type = heldKinds(sites, depth);
    heldCache.set(first, type);
    return type;
  }
  function heldKinds(sites, depth) {
    const held = heldItems(sites, depth);
    if (!held) return null;
    const kinds = new Set(held.items.map(item => item.cls ? typeKey(item.cls) + (item.ready ? '!' : '') : item.unit ?? item.name));
    return kinds.size === 1 && held.items[0].cls && !held.items[0].ready && !held.told ? held.items[0].cls : held;
  }
  // A list or dictionary in a variable: the function's own, its class's, the file's or an imported one.
  function heldVariable(name, info, owner, depth) {
    if (name.startsWith('py:')) {
      const [module, rest = ''] = name.slice(3).split('#');
      const file = rest && !rest.includes('.') ? perFile.get(pyModule(info.path, module)) : null;
      return file ? heldVariable(rest, file, -1, depth + 1) : null;
    }
    const symbols = info.facts.symbols ?? [], sites = refsNamed(info, 'holds', name);
    for (let cursor = owner; ; cursor = symbols[cursor][2]) {
      const here = sites.filter(ref => ref[1] === cursor);
      if (here.length) return heldType(here.map(ref => ({ info, ref })), depth + 1);
      if (cursor < 0) return null;
    }
  }
  // What a value is, from the facts the reader recorded about it.
  function typeOf(spec, info, owner, depth = 0) {
    if (!spec || depth > 24) return null;
    if (/^(?:item|each):/.test(spec)) { const place = spec.slice(5); return typeOf(place.startsWith('this.') ? 'member:' + place : 'var:' + place, info, owner, depth + 1); }
    if (spec.startsWith('new:')) return resolveClass(info, spec.slice(4));
    if (spec === 'this') return classOf(info, owner);
    if (spec.startsWith('member:')) return chainType(spec.slice(7).split('.'), info, owner, depth + 1);
    if (spec.startsWith('var:')) {
      const name = spec.slice(4), symbols = info.facts.symbols ?? [];
      for (let cursor = owner; ; cursor = cursor >= 0 ? symbols[cursor][2] : -2) {
        if (cursor >= 0 && paramsOf(info, cursor).includes(name)) return paramType(info, cursor, name, depth + 1);
        const held = refsNamed(info, 'holds', name).filter(ref => ref[1] === cursor);
        if (held.length) return heldType(held.map(ref => ({ info, ref })), depth + 1);
        const assign = refsNamed(info, 'assign', name).find(ref => ref[1] === cursor);
        if (assign) return typeOf(assign[4], info, cursor, depth + 1);
        if (cursor === -1 || cursor === -2) return null;
      }
    }
    if (spec.startsWith('param:')) {
      const symbols = info.facts.symbols ?? [];
      for (let cursor = owner; cursor >= 0; cursor = symbols[cursor][2]) {
        if (paramsOf(info, cursor).includes(spec.slice(6))) return paramType(info, cursor, spec.slice(6), depth + 1);
      }
    }
    if (spec.startsWith('call:')) return callType(spec.slice(5), info, owner, depth + 1);
    return null;
  }
  // What a call gives back: an instance when it constructs a class, the registry's pick when it builds from a
  // registry (MODELS.build), otherwise what the called function returns.
  function callType(target, info, owner, depth) {
    if (depth > 24 || target.includes('()')) return null;
    const names = target.replace('#', '.').split('.');
    if (names.length >= 2 && names.at(-1) === 'build' && registries.has(names.at(-2))) return { registry: names.at(-2) };
    const cls = target.startsWith('py:') ? pyResolve(info, target)?.cls : !target.includes('.') ? classInScope(info, owner, target) : null;
    if (cls) return cls;
    // HEADS[cfg.type](...): an object of one of the classes kept there, decided by that name.
    const kept = /^(?:py:[^#]*#)?[A-Z][A-Z0-9_]*$/.test(target) ? heldVariable(target, info, owner, depth + 1) : null;
    if (kept?.items) {
      const picks = refsOf(info, 'picks').filter(ref => ref[2] === target && ref[1] === owner).map(ref => ref[4]);
      return { items: kept.items.map(({ ready, ...item }) => item), by: [...new Set([...kept.by, ...picks])], ...(kept.open ? { open: true } : {}), ...(kept.told ? { told: kept.told } : {}) };
    }
    const found = resolveCall(info, owner, target, depth + 1);
    const unit = found?.to && units.get(found.to);
    if (!unit || unit.symbol === undefined) return null;
    const fnInfo = perFile.get(unit.path);
    if (isConstructor(unit.name)) return classOf(fnInfo, fnInfo.facts.symbols[unit.symbol][2]);
    for (const ref of fnInfo.facts.refs ?? []) {
      if (ref[0] !== 'returns' || ref[1] !== unit.symbol) continue;
      const type = typeOf(ref[2], fnInfo, unit.symbol, depth + 1);
      if (type) return type;
    }
    return null;
  }
  const isConstructor = name => name === 'constructor' || name === '__init__';
  function classInScope(info, from, name) {
    const symbols = info.facts.symbols ?? [];
    for (let cursor = from; ; cursor = symbols[cursor][2]) {
      for (const child of info.children.get(cursor) ?? []) if (symbols[child][1] === name && symbols[child][0] === 'class') return { info, index: child };
      if (cursor < 0) return null;
    }
  }
  // The classes registered in a registry (@MODELS.register_module()), nearest copy of each, plainest names first.
  // The config picks one at run time, so these are shown as likely connections, at most three.
  const registryCache = new Map();
  function registryClasses(name, fromPath, most = 3) {
    if (!registryCache.has(name)) {
      const list = [];
      for (const site of perFile.values()) for (const ref of site.facts.refs ?? []) {
        if (ref[0] === 'registers' && ref[2] === name && site.facts.symbols[ref[1]]?.[0] === 'class') list.push({ info: site, index: ref[1] });
      }
      registryCache.set(name, list);
    }
    const byName = new Map();
    for (const cls of registryCache.get(name)) {
      const key = cls.info.facts.symbols[cls.index][1];
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(cls);
    }
    const special = /video|control|camctrl|ladd|v2v|adaln|gdn|ltx|u_?shape|sprint|refine|inpaint|longsana/i;
    return [...byName.values()].map(copies => copies.find(cls => cls.info.path === nearest(fromPath, copies.map(item => item.info.path))))
      .sort((a, b) => Number(special.test(a.info.path + a.info.facts.symbols[a.index][1])) - Number(special.test(b.info.path + b.info.facts.symbols[b.index][1]))
        || a.info.facts.symbols[a.index][1].length - b.info.facts.symbols[b.index][1].length)
      .slice(0, most);
  }
  // Calling an object runs its forward (PyTorch modules) or __call__.
  function callObject(type, method, fromPath) {
    if (!type) return null;
    if (type.items) {
      const items = type.items.map(item => {
        if (item.unit) return method && units.get(item.unit).name !== method ? null : { key: item.key, unit: item.unit, names: [units.get(item.unit).name], name: units.get(item.unit).name };
        if (!item.cls) return { key: item.key, library: item.library, name: item.name, names: [item.name] };
        const to = method ? methodIn(item.cls, method) : item.ready ? methodIn(item.cls, '__init__') ?? item.cls.info.unitOf.get(item.cls.index) : methodIn(item.cls, 'forward') ?? methodIn(item.cls, '__call__');
        return to ? { key: item.key, unit: to, name: className(item.cls), names: classNames(item.cls) } : null;
      }).filter(Boolean);
      const many = [...new Set(items.map(item => item.unit).filter(Boolean))];
      if (!many.length) return null;
      return { many, confidence: 'likely', rule: 'held', label: method ?? 'runs one of several', held: { items, by: type.by ?? [], ...(type.open ? { open: true } : {}), ...(type.told ? { told: type.told } : {}) } };
    }
    if (type.union) {
      const many = [...new Set(type.union.flatMap(item => { const found = callObject(item, method, fromPath); return found ? found.many ?? [found.to] : []; }))];
      return many.length ? { many, confidence: 'likely', rule: 'possible', label: (method ?? 'forward') + ' (depends on the caller)' } : null;
    }
    if (type.registry) {
      const many = registryClasses(type.registry, fromPath).map(cls => methodIn(cls, method ?? 'forward') ?? (method ? null : methodIn(cls, '__call__'))).filter(Boolean);
      return many.length ? { many, confidence: 'likely', rule: 'registry', label: `${method ?? 'forward'} of the model chosen by config` } : null;
    }
    const to = method ? methodIn(type, method) : methodIn(type, 'forward') ?? methodIn(type, '__call__');
    return to ? { to, confidence: 'proven' } : null;
  }
  const paramsOf = (info, index) => {
    info.params ??= new Map(refsOf(info, 'params').map(ref => [ref[1], ref[2]?.split(',') ?? []]));
    return info.params.get(index) ?? [];
  };
  // A receiver chain such as service.engine or this.store.jobs: the type of its first name, then of each field.
  function chainType(parts, info, owner, depth = 0) {
    if (!parts.length || parts.some(part => part.endsWith('()')) || globalReceivers.has(parts[0])) return null;
    // A class named directly (Store.open()) gives its static methods.
    let type = parts[0] === 'this' ? classOf(info, owner) : parts[0] === 'super' ? parentClass(classOf(info, owner)) : typeOf('var:' + parts[0], info, owner, depth + 1) ?? classInScope(info, owner, parts[0]);
    for (const field of parts.slice(1)) type = type?.registry || type?.union || type?.items ? null : fieldType(type, field, depth + 1);
    return type;
  }
  const sameClass = (a, b) => a && b && a.info === b.info && a.index === b.index;
  // The type a parameter receives: what every call site (or 'new' site, for a constructor) passes in that position,
  // when they all agree.
  const paramCache = new Map();
  // Every place that makes an object, by the class it makes: found once, not again for each parameter.
  let makers = null;
  const madeBy = cls => {
    if (!makers) {
      makers = new Map();
      for (const site of perFile.values()) for (const ref of site.facts.refs ?? []) {
        if (ref[0] !== 'new' || typeof ref[2] !== 'string') continue;
        const made = resolveClass(site, ref[2]);
        if (!made) continue;
        const key = made.info.path + ':' + made.index;
        if (!makers.has(key)) makers.set(key, []);
        makers.get(key).push([site, ref]);
      }
    }
    return makers.get(cls.info.path + ':' + cls.index) ?? [];
  };
  function paramType(info, owner, name, depth) {
    const key = info.path + ':' + owner + ':' + name;
    if (paramCache.has(key)) return paramCache.get(key);
    if (depth > 28) return null;
    paramCache.set(key, null); // Guards against cycles while this one is worked out.
    const position = paramsOf(info, owner).indexOf(name), symbols = info.facts.symbols ?? [];
    const found = new Map();
    const take = (argument, site, from) => {
      const type = typeOf(String(argument ?? '').split(',')[position], site, from, depth + 1);
      for (const item of membersOf(type)) found.set(typeKey(item), item);
    };
    const cls = classOf(info, owner);
    if (isConstructor(symbols[owner]?.[1]) && cls) {
      for (const [site, ref] of madeBy(cls)) take(ref[4], site, ref[1]);
      const init = info.unitOf.get(owner);
      for (const { site, ref } of callSites().get(symbols[cls.index][1]) ?? []) {
        if (init && resolveCall(site, ref[1], ref[2], depth + 1)?.to === init) take(ref[4], site, ref[1]);
      }
    } else if (info.unitOf.has(owner)) {
      const unit = info.unitOf.get(owner);
      for (const { site, ref } of callSites().get(symbols[owner][1]) ?? []) {
        if (resolveCall(site, ref[1], ref[2], depth + 1)?.to === unit) take(ref[4], site, ref[1]);
      }
    }
    // Callers that pass different kinds of object (a few at most) leave each as a possibility.
    const seen = found.size === 1 ? [...found.values()][0] : found.size > 1 && found.size <= 3 ? { union: [...found.values()] } : null;
    // No call site tells: the class its TypeScript annotation names.
    const type = seen ?? typeOf(refsNamed(info, 'typed', name).find(ref => ref[1] === owner)?.[4], info, owner, depth + 1);
    paramCache.set(key, type);
    return type;
  }
  // Calls that pass arguments, by the name they call.
  let sitesByName = null;
  function callSites() {
    if (sitesByName) return sitesByName;
    sitesByName = new Map();
    for (const site of perFile.values()) for (const ref of site.facts.refs ?? []) {
      if (ref[0] !== 'calls' || ref[4] === undefined) continue;
      const name = typeof ref[2] === 'number' ? site.facts.symbols[ref[2]]?.[1] : String(ref[2]).replace(/^local:/, '').split('#').at(-1).split('.').at(-1);
      if (!name) continue;
      if (!sitesByName.has(name)) sitesByName.set(name, []);
      sitesByName.get(name).push({ site, ref });
    }
    return sitesByName;
  }
  // Fields set from outside the class, such as pipeline.engine = this, by field name.
  let outsideByField = null;
  function outsideAssigns() {
    if (outsideByField) return outsideByField;
    outsideByField = new Map();
    for (const site of perFile.values()) for (const ref of site.facts.refs ?? []) {
      if (ref[0] !== 'assign' || typeof ref[2] !== 'string' || ref[2].startsWith('this.') || !ref[2].includes('.')) continue;
      const [receiver, field] = ref[2].split('.');
      if (!outsideByField.has(field)) outsideByField.set(field, []);
      outsideByField.get(field).push({ site, ref, receiver });
    }
    return outsideByField;
  }
  function fieldType(cls, field, depth = 0) {
    if (!cls || cls.registry || cls.union || cls.items || depth > 24) return null;
    const symbols = cls.info.facts.symbols ?? [];
    // A field that is a list or dictionary: everything put into it, anywhere in the class.
    const inClass = ref => { const owner = classOf(cls.info, ref[1]); return owner && owner.index === cls.index; };
    const sites = [...refsNamed(cls.info, 'holds', 'this.' + field).filter(inClass), ...refsNamed(cls.info, 'holds', field).filter(ref => ref[1] === cls.index)].map(ref => ({ info: cls.info, ref }));
    const held = heldType(sites, depth + 1);
    if (held) return held;
    // A field can be set to different kinds of object in different branches (FlashAttention or LiteLA): keep each.
    const found = new Map();
    for (const ref of refsNamed(cls.info, 'assign', 'this.' + field)) {
      if (!inClass(ref)) continue;
      const type = typeOf(ref[4], cls.info, ref[1] >= 0 && symbols[ref[1]] ? ref[1] : cls.index, depth + 1);
      if (type?.items) return type;
      for (const item of membersOf(type)) found.set(typeKey(item), item);
    }
    if (found.size === 1) return [...found.values()][0];
    if (found.size > 1) return { union: [...found.values()].slice(0, 3) };
    // Set in a parent class's constructor.
    const parent = (cls.info.facts.refs ?? []).find(ref => ref[0] === 'extends' && ref[1] === cls.index);
    const inherited = parent && fieldType(resolveClass(cls.info, parent[2]), field, depth + 1);
    if (inherited) return inherited;
    for (const { site, ref, receiver } of outsideAssigns().get(field) ?? []) {
      if (!sameClass(typeOf('var:' + receiver, site, ref[1], depth + 1), cls)) continue;
      const type = typeOf(ref[4], site, ref[1], depth + 1);
      if (type) return type;
    }
    return null;
  }
  const reachCache = new Map();
  function reachable(path) {
    if (reachCache.has(path)) return reachCache.get(path);
    const seen = new Set([path]), queue = [path];
    while (queue.length) for (const next of perFile.get(queue.shift())?.imports ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    reachCache.set(path, seen);
    return seen;
  }
  // Whether the first name of a call is a browser or library object here: then a project function of the same name is a
  // coincidence. Only a value's own methods count (context.stroke, not ref.current.save), but anything under an import.
  function leadsOutside(info, from, parts) {
    const symbols = info.facts.symbols ?? [], marks = refsNamed(info, 'typed', parts[0]);
    if (parts.slice(0, -1).includes('props') && info.facts.lang !== 'python') return true; // Given by the parent component.
    if (!marks.length) return false;
    for (let cursor = from; ; cursor = symbols[cursor][2]) {
      const mark = marks.find(ref => ref[1] === cursor);
      if (mark) return mark[4] === 'library' || mark[4] === 'outside' && parts.length === 2;
      if (cursor < 0) return false;
      if (paramsOf(info, cursor).includes(parts[0]) || refsNamed(info, 'assign', parts[0]).some(ref => ref[1] === cursor)) return false;
    }
  }
  const testFile = path => /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e)\/|\.(?:test|spec|stories)\.[^/]+$|(?:^|\/)test_[^/]*\.py$/.test(path);
  const uniqueByName = (name, scope, fromPath) => {
    if (!name || commonNames.has(name)) return null;
    // The app itself never runs its tests' helpers.
    const candidates = (functionsByName.get(name) ?? []).filter(id => (!scope || scope.has(units.get(id).path)) && (!fromPath || testFile(fromPath) || !testFile(units.get(id).path)));
    if (candidates.length === 1) return candidates[0];
    // The same function in copies of one file (a repository that holds two copies of a package): the nearest copy.
    const qnames = new Set(candidates.map(id => units.get(id).qname)), paths = candidates.map(id => units.get(id).path);
    if (fromPath && candidates.length > 1 && qnames.size === 1 && new Set(paths.map(path => path.split('/').slice(-2).join('/'))).size === 1) {
      const pick = nearest(fromPath, paths);
      return candidates.find(id => units.get(id).path === pick) ?? null;
    }
    return null;
  };
  // Where the called item comes from: the list or dictionary, the loop variable that holds its key, and whether a
  // loop runs every item (each) or one is picked.
  function placeOf(info, from, name) {
    const assigns = refsOf(info, 'assign').filter(ref => ref[1] === from);
    const own = assigns.find(ref => ref[2] === name && /^(?:item|each|member|var):/.test(String(ref[4])));
    const place = own ? String(own[4]).replace(/^\w+:/, '') : name, looped = !!own && /^(?:item|each):/.test(own[4]);
    const keys = assigns.filter(ref => ref[4] === 'key:' + place || (!looped && ref[4] === 'each:' + place)).map(ref => ref[2]);
    const picks = refsOf(info, 'picks').filter(ref => ref[1] === from && (ref[2] === name || ref[2] === place)).map(ref => ref[4]);
    const each = looped || picks.some(pick => keys.includes(pick));
    return { place, object: name, keys, each, picks: picks.filter(pick => !keys.includes(pick)) };
  }
  function resolveCall(info, from, target, depth = 0) {
    const symbols = info.facts.symbols ?? [];
    // What was told about exactly this call comes before anything worked out from the code.
    const known = info.told && typeof target === 'string' ? toldAt(info, from, target.replace(/^local:/, '')) : [];
    if (known.length) {
      const object = callObject(heldType(known.map(ref => ({ info, ref })), depth + 1), null, info.path);
      if (object) return object.held ? { ...object, held: { ...object.held, ...placeOf(info, from, target.replace(/^local:/, '')) } } : object;
    }
    if (typeof target === 'string' && target.startsWith('local:')) {
      // A function kept in a variable of this file: only a function of that name in scope, never a same-named one elsewhere.
      const name = target.slice(6);
      for (let cursor = from; ; cursor = symbols[cursor][2]) {
        for (const child of info.children.get(cursor) ?? []) {
          const [kind, childName] = symbols[child];
          if (childName === name && callable(kind) && info.unitOf.has(child)) return { to: info.unitOf.get(child), confidence: 'proven' };
        }
        if (cursor < 0) return null;
      }
    }
    if (typeof target === 'number') return info.unitOf.has(target) ? { to: info.unitOf.get(target), confidence: 'proven' } : null;
    if (/^(?:py:[^#]*#)?[A-Z][A-Z0-9_]*$/.test(target)) {
      const object = callObject(heldVariable(target, info, from, depth + 1), null, info.path);
      if (object) return object.held ? { ...object, held: { ...object.held, ...placeOf(info, from, target) } } : object;
    }
    if (target.startsWith('py:')) {
      const found = pyResolve(info, target);
      if (found?.unit) return { to: found.unit, confidence: 'proven' };
      if (found?.cls) { const init = methodIn(found.cls, '__init__') ?? found.cls.info.unitOf.get(found.cls.index); return init ? { to: init, confidence: 'proven' } : null; }
      return null;
    }
    if (target.startsWith('#')) {
      const index = info.top.get(target.slice(1));
      return index !== undefined && info.unitOf.has(index) ? { to: info.unitOf.get(index), confidence: 'proven' } : null;
    }
    if (/^\.\.?\//.test(target)) {
      const [specifier, member = ''] = target.split('#');
      const found = jsLookup(resolveModule(info.path, specifier), member.split('.'));
      if (!found) return null;
      const { info: targetInfo, index, rest } = found;
      // An object made once and shared: export const store = new Store().
      if (index === undefined) {
        const method = rest.length ? methodIn(chainType([found.variable, ...rest.slice(0, -1)], targetInfo, -1, depth + 1), rest.at(-1)) : null;
        return method ? { to: method, confidence: 'proven' } : null;
      }
      if (!rest.length) return targetInfo.unitOf.has(index) ? { to: targetInfo.unitOf.get(index), confidence: 'proven' } : null;
      if (targetInfo.facts.symbols[index][0] === 'class') {
        const method = methodIn({ info: targetInfo, index }, rest.at(-1));
        return method ? { to: method, confidence: 'proven' } : null;
      }
      const nested = (targetInfo.children.get(index) ?? []).find(child => targetInfo.facts.symbols[child][1] === rest.at(-1) && targetInfo.unitOf.has(child));
      return nested !== undefined ? { to: targetInfo.unitOf.get(nested), confidence: 'proven' } : null;
    }
    const parts = target.split('.');
    if (target === 'super') { const to = methodIn(parentClass(classOf(info, from)), 'constructor'); return to ? { to, confidence: 'proven' } : null; }
    if (parts.length === 1) {
      for (let cursor = from; ; cursor = symbols[cursor][2]) {
        for (const child of info.children.get(cursor) ?? []) {
          const [kind, name] = symbols[child];
          if (name === target && callable(kind) && info.unitOf.has(child)) return { to: info.unitOf.get(child), confidence: 'proven' };
        }
        if (cursor < 0) break;
      }
      const local = classInScope(info, from, target);
      if (local) { const init = methodIn(local, '__init__') ?? methodIn(local, 'constructor'); if (init) return { to: init, confidence: 'proven' }; }
      const object = callObject(typeOf('var:' + target, info, from, depth + 1), null, info.path);
      if (object) return object.held ? { ...object, held: { ...object.held, ...placeOf(info, from, target) } } : object;
      const unique = leadsOutside(info, from, parts) ? null : uniqueByName(target, reachable(info.path), info.path);
      return unique ? { to: unique, confidence: 'likely', rule: 'name' } : null;
    }
    if (globalReceivers.has(parts[0])) return null;
    const last = parts.at(-1).replace(/\(\)$/, '');
    const receiver = chainType(parts.slice(0, -1), info, from, depth);
    if (receiver?.registry || receiver?.union || receiver?.items) {
      const picked = callObject(receiver, last, info.path);
      if (picked) return picked.held ? { ...picked, held: { ...picked.held, ...placeOf(info, from, parts.slice(0, -1).join('.')) } } : picked;
    }
    const method = receiver?.registry || receiver?.union || receiver?.items ? null : methodIn(receiver, last);
    if (method) return { to: method, confidence: 'proven' };
    // Calling an object kept in a field or variable (self.model(x)) runs its forward.
    if (!parts.some(part => part.endsWith('()'))) {
      const object = callObject(chainType(parts, info, from, depth), null, info.path);
      if (object) return object.held ? { ...object, held: { ...object.held, ...placeOf(info, from, target) } } : object;
    }
    // A factory chain such as db.doc(path).set: the function 'set' defined inside a function 'doc'.
    const factory = parts.at(-2)?.endsWith('()') ? parts.at(-2).slice(0, -2) : null;
    if (factory) {
      const asked = factory + '>' + last;
      if (!insideOf.has(asked)) insideOf.set(asked, (functionsByName.get(last) ?? []).filter(id => {
        const unit = units.get(id), owner = perFile.get(unit.path);
        for (let cursor = owner.facts.symbols[unit.symbol][2]; cursor >= 0; cursor = owner.facts.symbols[cursor][2]) if (owner.facts.symbols[cursor][1] === factory) return true;
        return false;
      }));
      const candidates = insideOf.get(asked);
      if (candidates.length === 1) return { to: candidates[0], confidence: 'likely', rule: 'factory' };
    }
    if (parts.some(part => part.endsWith('()'))) return null;
    const unique = leadsOutside(info, from, parts) ? null : uniqueByName(last, parts[0] === 'this' ? null : reachable(info.path), info.path);
    return unique ? { to: unique, confidence: 'likely', rule: 'name' } : null;
  }
  // Calls the engine could not follow, kept per unit so a map can say what it could not see. Calls into libraries
  // (torch, diffusers…) are kept apart: they leave the project, they are not gaps.
  const pyBuiltins = new Set(('len range isinstance issubclass list dict tuple set frozenset print super enumerate zip getattr setattr hasattr '+
    'delattr type str int float bool min max sum sorted reversed any all open iter next aiter anext abs round map filter vars dir id hash repr format '+
    'divmod pow callable eval exec globals locals property staticmethod classmethod object').split(' '));
  function fieldLibrary(cls, field, depth = 0) {
    if (!cls || depth > 4) return null;
    for (const ref of cls.info.facts.refs ?? []) {
      if (ref[0] !== 'assign' || ref[2] !== 'this.' + field || typeof ref[4] !== 'string' || !ref[4].startsWith('call:py:')) continue;
      const target = ref[4].slice(5);
      if (!pyInternal(cls.info, target)) return target.slice(3).split(/[.#]/)[0];
    }
    const parent = (cls.info.facts.refs ?? []).find(ref => ref[0] === 'extends' && ref[1] === cls.index);
    return parent ? fieldLibrary(resolveClass(cls.info, parent[2]), field, depth + 1) : null;
  }
  function noteGap(info, unitId, target) {
    if (typeof target !== 'string') return;
    const unit = units.get(unitId);
    let name = target.replace(/^local:/, '');
    // A call on a field holding a library object (self.scheduler.step, self.proj(x)) leads into that library.
    const head = name.split('.');
    if (head[0] === 'this' && head.length >= 2) {
      const library = fieldLibrary(classOf(info, unit.symbol ?? -1), head[1]);
      if (library) { (unit.libraries ??= new Set()).add(library); return 'library:' + library; }
    }
    if (commonNames.has(name.split(/[.#]/).at(-1).replace(/[()]/g, ''))) return;
    if (name.startsWith('py:')) {
      if (!pyInternal(info, name)) { const library = name.slice(3).split(/[.#]/)[0].replace(/^\.+/, ''); (unit.libraries ??= new Set()).add(library); return 'library:' + library; }
      name = name.slice(3).replace('#', '.');
    } else {
      const parts = name.split('.'), last = parts.at(-1).replace(/\(\)$/, '');
      // A field holding a library object (self.proj = nn.Linear(...)) leads into that library, not into a gap.
      if (parts[0] === 'this' && parts.length >= 2) {
        const library = fieldLibrary(classOf(info, unit.symbol ?? -1), parts[1]);
        if (library) { (unit.libraries ??= new Set()).add(library); return 'library:' + library; }
      }
      const internal = /^\.\.?\//.test(name) || parts[0] === 'this' && !commonNames.has(last) || parts.length === 1 && functionsByName.has(name);
      if (!internal || globalReceivers.has(parts[0]) || pyBuiltins.has(parts[0])) return;
    }
    if (info.facts.lang === 'python') name = name.replace(/^this\./, 'self.');
    const gaps = (unit.gaps ??= new Map());
    if (gaps.size < 20 || gaps.has(name)) gaps.set(name, (gaps.get(name) ?? 0) + 1);
    return 'gap';
  }
  const addEdge = (from, to, edge) => {
    if (!from || !to || from === to || !units.has(to)) return;
    const list = edges.get(from);
    if (list.some(item => item.to === to)) return;
    const value = { from, to, ...edge };
    list.push(value); incoming.get(to).push(value);
  };

  // Pass 2: calls, constructors and facts each unit records.
  for (const info of perFile.values()) {
    for (const [refIndex, ref] of (info.facts.refs ?? []).entries()) {
      const [kind, from, target, line] = ref;
      if (!['calls', 'new', 'sends', 'url', 'op', 'passes'].includes(kind)) continue;
      const unit = unitAt(info, from, line);
      if (!unit) continue;
      const site = `${info.path}:${line}`;
      if (kind === 'calls') {
        const found = resolveCall(info, from, target);
        for (const to of found ? found.many ?? [found.to] : []) addEdge(unit, to, { ref: site, confidence: found.confidence, ...(found.rule ? { rule: found.rule } : {}), ...(found.label ? { label: found.label } : {}) });
        const missing = found ? null : noteGap(info, unit, target);
        // How each call resolved, for the Flow layer: its targets, or what it is when unresolved.
        (info.calls ??= new Map()).set(refIndex, { to: found ? found.many ?? [found.to] : [], confidence: found?.confidence, rule: found?.rule, ...(found?.held ? { held: found.held } : {}), target, missing: found ? null : missing ?? 'noise' });
      } else if (kind === 'new' && typeof target === 'string') {
        const cls = resolveClass(info, target);
        const constructor = cls && methodIn(cls, 'constructor');
        if (constructor) addEdge(unit, constructor, { ref: site, confidence: 'proven', label: 'new ' + cls.info.facts.symbols[cls.index][1] });
        (info.calls ??= new Map()).set(refIndex, { to: constructor ? [constructor] : [], confidence: 'proven', target, missing: constructor ? null : 'noise' });
      } else if (kind === 'passes') {
        // <button onClick={save}>: save runs when the user clicks.
        const found = resolveCall(info, from, target), label = String(ref[4] ?? '').replace(/^on/, 'on ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
        for (const to of found ? found.many ?? [found.to] : []) addEdge(unit, to, { ref: site, confidence: found.confidence, rule: 'event', label });
      } else if (kind === 'sends') {
        for (const handler of toolUnits.get(target) ?? []) addEdge(unit, handler, { ref: site, confidence: 'likely', rule: 'tool', label: 'tool ' + target });
      } else if (kind === 'url') {
        const method = typeof ref[4] === 'string' ? ref[4] : null;
        const matches = routeUnits.filter(route => route.regex?.test(target) && (!method || !/^[A-Z]+ /.test(route.pattern) || route.pattern.startsWith(method + ' ')));
        if (!matches.length) {
          const segments = target.split('/').filter(Boolean);
          const loose = routeUnits.filter(route => {
            const other = route.pattern.replace(/^[A-Z]+ /, '').split('/').filter(Boolean);
            return segments.length > 1 && other.length > 1 && other[0] === segments[0] && (other.at(-1) === segments.at(-1) || other.at(-1).replace(/[()]/g, '').split('|').includes(segments.at(-1)));
          });
          if (loose.length === 1) matches.push(loose[0]);
        }
        for (const route of matches.slice(0, 3)) addEdge(unit, route.unit, { ref: site, confidence: 'likely', rule: 'http', label: (method ? method + ' ' : '') + target });
      } else if (kind === 'op') {
        const match = queueValues.exec(target);
        if (match) {
          const table = target.startsWith('write') ? writes : checks;
          if (!table.has(match[1])) table.set(match[1], new Map());
          if (!table.get(match[1]).has(unit)) table.get(match[1]).set(unit, site);
        }
        const owner = units.get(unit);
        (owner.ops ??= []).length < 40 && owner.ops.push([target, line]);
      }
    }
  }
  // Work left in a queue reaches the code that picks it up: a write of status 'queued' to a check of status 'queued'.
  for (const [value, writers] of writes) {
    const runners = [...(checks.get(value)?.keys() ?? [])];
    if (!runners.length || runners.length > 6) continue;
    for (const [writer, site] of writers) for (const runner of runners) addEdge(writer, runner, { ref: site, confidence: 'likely', rule: 'queue', label: value + ' work' });
  }
  return { units, edges, incoming, files: perFile, stale, stats: {
    files: perFile.size, units: units.size, edges: [...edges.values()].reduce((sum, list) => sum + list.length, 0),
  } };
}
