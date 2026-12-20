// DeNest engine, server side only: the Logic layer of a floor. Steps are blocks and the data passed between them are
// the arrows, named: splits, merges, values that go around a loop again, work that runs together and the ends of the
// flow. Built from the names each call reads and writes (recorded by the reader, names only) and the calls the
// resolver already followed.
// Levels stay small: a step that calls project code opens that function's own level, and when one function holds too
// many steps (a long training loop), its biggest loop bodies and branches become regions, each opening as its own
// level. An inner level's dotted ends point at the blocks that feed it and the blocks it feeds one level up.
import { plumbing, lastName, shown } from './flow.mjs';

const isTemp = name => name.startsWith('@');
// A data item of a shape: ['io', call, reads, writes] or ['op', reads, writes] (not a list of names that starts with 'op').
const isData = value => value[0] === 'io' ? Array.isArray(value[2]) && Array.isArray(value[3]) : value[0] === 'op' && Array.isArray(value[1]) && Array.isArray(value[2]);
const isState = name => /^(?:self|this)\./.test(name);
const plain = name => name.replace(/^~/, '');
const baseOf = name => plain(name).split('.')[0];
// Training updates are steps even on a value the function made (loss.backward()).
const updateMethods = new Set(['backward', 'step', 'clip_grad_norm_']);
// Calls that reshape, move or combine data rather than being a step: built-ins, methods of plain values and math.
const dataMethods = new Set(('len int str float bool list dict tuple set enumerate zip sorted reversed map filter getattr hasattr setattr ' +
  'isinstance type open iter next aiter anext __iter__ __next__ __aiter__ __anext__ any all round id hash vars super property staticmethod classmethod ' +
  'String Number Boolean Array Object JSON Math Date Map Set Promise Symbol BigInt RegExp URL URLSearchParams Buffer ' +
  'keys values entries items append extend insert pop remove clear update get setdefault copy format split rsplit strip lstrip rstrip ' +
  'join replace startswith endswith lower upper encode decode view reshape permute transpose unsqueeze squeeze flatten unflatten ' +
  'mean std var sum prod float long int half bfloat16 item tolist numpy chunk to cuda cpu detach clone size type_as expand expand_as ' +
  'repeat repeat_interleave masked_fill index_select gather scatter narrow contiguous fill_ zero_ mul add sub div pow neg ' +
  'cos sin tan atan atan2 arctan exp log log1p sqrt rsqrt square abs norm vector_norm logical_or logical_and logical_not roll ' +
  'sigmoid softmax log_softmax tanh relu silu gelu clamp clip lerp where flip interpolate pad matmul bmm einsum outer ' +
  'map filter forEach reduce flatMap find findIndex some every sort slice splice push shift unshift concat indexOf includes ' +
  'has set delete toString toFixed trim trimStart trimEnd padStart padEnd toLowerCase toUpperCase charAt codePointAt at fill ' +
  'then catch finally parse stringify assign freeze fromEntries isArray now floor ceil min max random').split(' '));
// Switching modes, syncing and bookkeeping: work beside the data, not a step of it.
const sideMethods = new Set(('eval train zero_grad requires_grad_ set_epoch wait_for_everyone unwrap_model barrier synchronize ' +
  'empty_cache manual_seed seed set_seed gc collect').split(' '));
const sideWork = /(?:^|[._])(?:log|logs|logger|logging|print|tqdm|wandb|tensorboard|writer|timer|timedelta|perf_counter|time|tic|toc|debug|info|warn|warning)(?:$|[._])|LogBuffer|^(?:DebugUnderflowOverflow)$/i;
const isError = name => /(?:Error|Exception)$/.test(lastName(name));
// A function of the project itself is only left out when it is plainly logging; warn() or info() may be a step.
const ownSideWork = /(?:^|[._])(?:log(?!_(?:in|out))|logs|logger|logging|print|tqdm|wandb|tensorboard|perf_counter|tic|toc|debug)(?:$|[._])/i;
// Calls that end the flow where they stand, like an error.
const endsFlow = /^(?:sys\.exit|os\._exit|exit|quit|process\.exit|(?:flask|werkzeug\.exceptions)\.abort|(?:[\w.]*\.)?(?:context|ctx|servicer_context)\.abort(?:_with_status)?)$/;
// File writes beside the data (json.dump of a cache) and timer variables are side work too.
const sideCalls = /^(?:py:)?(?:json|pickle|yaml|csv)[.#](?:dump|dumps)$|(?:^|\.)(?:dump_json|write_json)$/;
const timerName = /(?:^|_)(?:time|tic|toc|elapsed|duration|timer)(?:_|$)/;

const opposite = { '<': '≥', '<=': '>', '>': '≤', '>=': '<', '=': '≠', '!=': '=', in: 'not in', 'not in': 'in' }, signs = { '<=': '≤', '>=': '≥', '!=': '≠' };
const sign = (op, not) => not ? opposite[op] : signs[op] ?? op;
// What a branch checks, as the reader recorded it, in words: 'name = psd', 'head is RayHead', 'no prev_bev', 'open ≥ limit'.
const checkText = (check, not = false) => {
  if (!Array.isArray(check)) return '';
  const [kind, name, values] = check;
  if (kind === 'not') return checkText(name, !not);
  if (kind === 'and' || kind === 'or') {
    const parts = check.slice(1).map(part => checkText(part, not));
    return parts.every(Boolean) ? parts.join((kind === 'and') !== not ? ' and ' : ' or ') : '';
  }
  const what = shown(name), list = Array.isArray(values) ? values.join(' or ') : '';
  return kind === 'is' ? `${what} is ${not ? 'not ' : ''}${list}` : kind === 'eq' ? `${what} ${not ? '≠' : '='} ${list}` : kind === 'has' ? `${what} ${not ? 'has no' : 'has'} ${list}`
    : kind === 'cmp' ? `${what} ${sign(values, not)} ${shown(check[3])}` : kind === 'call' ? `${not ? 'not ' : ''}${what}()`
    : kind === 'none' ? (not ? `${what} is given` : `no ${what}`) : kind === 'on' ? (not ? `not ${what}` : what) : '';
};
const checkNames = check => !Array.isArray(check) ? [] : check[0] === 'cmp' ? [check[1], check[3]].map(name => name.replace(/^len\((.+)\)$/, '$1')).filter(name => !/^-?[\d.]/.test(name)) : check[0] === 'not' ? checkNames(check[1]) : check[0] === 'and' || check[0] === 'or' ? check.slice(1).flatMap(checkNames) : [check[1]];
// Whether a check is true for one held item: true, false, or null when that cannot be known from the code.
const checkItem = (check, item, held) => {
  if (!Array.isArray(check)) return null;
  const [kind, name, values] = check;
  if (kind === 'not') { const inner = checkItem(name, item, held); return inner === null ? null : !inner; }
  if (kind === 'and' || kind === 'or') {
    const parts = check.slice(1).map(part => checkItem(part, item, held)), stop = kind === 'or';
    return parts.includes(stop) ? stop : parts.includes(null) ? null : !stop;
  }
  if (kind === 'is') return name === held.object ? values.some(value => item.names?.includes(value)) : null;
  if ((kind === 'eq' || kind === 'has') && held.keys?.includes(name) && item.key) return values.some(value => kind === 'eq' ? value === item.key : item.key.includes(value));
  return null;
};

export function logicFloor(graph, rootId, options) {
  const { builder, label, skip, depth = 0, floors, budget, levelKey = 'root', maxBlocks = 12, outer = null, story = false } = options;
  const root = graph.units.get(rootId), info = root && graph.files?.get(root.path);
  const shape = options.items ?? info?.facts.shapes?.[root?.symbol];
  if (!shape) return null;
  const level = { nodes: [], edges: [], groups: [] }, readsOf = new Map(), order = new Map(), notShown = new Set(), regions = [];
  // Where each block stands: the arms of ifs, tries and parallel work around it, to know what can follow what.
  const trail = [], trails = new Map(), stops = new Set();
  const node = fields => {
    const id = builder.nodeId();
    level.nodes.push({ id, kind: 'step', desc: '', ...fields, label: String(fields.label).slice(0, 60) });
    trails.set(id, [...trail]);
    order.set(id, order.size);
    return id;
  };
  const edge = (from, to, name, kind = 'data', extra = {}) => {
    if (!from || !to || (from === to && kind !== 'loop')) return;
    const text = isTemp(name) ? '' : plain(name);
    const found = level.edges.find(e => e.from === from && e.to === to && e.kind === kind);
    if (found) { if (text && !found.names.includes(text)) found.names.push(text); return; }
    level.edges.push({ id: builder.edgeId(), from, to, kind, names: text ? [text] : [], ...extra });
  };

  // Who last wrote each name: block ids, or 'input:x' for data that came in as x. A read of a.b matches a writer of a.
  // A name with an empty set was written by plain code (a constant, a timer): it is not an input.
  const lookup = (defs, name) => {
    for (let key = plain(name); key; key = key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : '') {
      if (defs.has(key)) return defs.get(key);
      if (isState(key) && key.split('.').length <= 2) break;
    }
    return null;
  };
  const copy = defs => new Map([...defs].map(([k, v]) => [k, new Set(v)]));
  const merge = (into, from) => { for (const [k, v] of from) { if (!into.has(k)) into.set(k, new Set()); for (const p of v) into.get(k).add(p); } return into; };
  // Stored state: a self./this. field one method of the class writes (outside its constructor) and another reads.
  // It shows as a store block: dashed arrows into it from the blocks that save it, out of it to the blocks that use it.
  const state = (() => {
    const owner = root.qname.includes('.') ? root.qname.slice(0, root.qname.lastIndexOf('.')) : null;
    const written = new Map(), read = new Map();
    if (!owner) return { written, read };
    for (const unit of graph.units.values()) {
      if (unit.path !== root.path || !unit.qname.startsWith(owner + '.') || unit.qname.slice(owner.length + 1).includes('.')) continue;
      if (['__init__', 'constructor'].includes(unit.name)) continue;
      const walk = value => {
        if (!Array.isArray(value)) return;
        if (isData(value)) {
          const [r, w] = value[0] === 'io' ? [value[2], value[3]] : [value[1], value[2]];
          for (const name of w) if (isState(plain(name))) { const key = plain(name).split('.').slice(0, 2).join('.'); if (!written.has(key)) written.set(key, new Set()); written.get(key).add(unit.id); }
          for (const name of r) if (isState(name)) { const key = name.split('.').slice(0, 2).join('.'); if (!read.has(key)) read.set(key, new Set()); read.get(key).add(unit.id); }
          return;
        }
        value.forEach(walk);
      };
      walk(graph.files.get(unit.path)?.facts.shapes?.[unit.symbol]);
    }
    return { written, read };
  })();
  const stores = new Map();
  const storeNode = name => {
    const key = plain(name).split('.').slice(0, 2).join('.');
    if (!stores.has(key)) stores.set(key, node({ label: key.replace(/^(?:this|self)\./, ''), kind: 'store', state: key,
      desc: `Stored on the object as ${key}: other methods of the class read or change it.` }));
    return stores.get(key);
  };
  const stateKey = name => plain(name).split('.').slice(0, 2).join('.');
  // Values from a loop's previous round: at the start of a round every known name holds one (an 'old:name' entry with
  // the loop), and giving the name a new value ends that. Entries follow defs, so a value only some paths replace may
  // still be the old one after them.
  const oldKey = name => 'old:' + plain(name);
  const oldIn = (defs, name) => {
    for (let key = plain(name); key; key = key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : '') {
      if (defs.has('old:' + key)) return defs.get('old:' + key);
      if (defs.has(key)) return null;
    }
    return null;
  };
  const write = (defs, name, producers, keepOld = false) => {
    if (!keepOld && !name.startsWith('~')) for (const key of [...defs.keys()]) if (key === oldKey(name) || key.startsWith(oldKey(name) + '.')) defs.delete(key);
    defs.set(plain(name), new Set(producers));
    // Saved for other methods: the blocks that made it feed the store.
    if (isState(plain(name)) && [...(state.read.get(stateKey(name)) ?? [])].some(u => u !== rootId))
      for (const p of producers) if (!String(p).startsWith('input:')) edge(p, storeNode(name), name, 'state');
  };

  // The function's parameters.
  const params = new Set(((info.facts.refs ?? []).find(ref => ref[0] === 'params' && ref[1] === root.symbol)?.[2] ?? '').split(',').filter(Boolean));
  const pending = [], inputs = new Map();
  const toInput = (base, id, name) => {
    if (!inputs.has(base)) inputs.set(base, new Map());
    const readers = inputs.get(base);
    if (!readers.has(id)) readers.set(id, new Set());
    readers.get(id).add(plain(name));
  };
  // For each block, the loops whose previous round each value it reads may come from ('any': nothing made it yet).
  const carriedInto = new Map();
  const known = name => params.has(baseOf(name)) || isState(name) || !!(outer?.defs && lookup(outer.defs, name));
  const read = (defs, id, name) => {
    const producers = lookup(defs, name);
    if (!carriedInto.has(id)) carriedInto.set(id, new Map());
    carriedInto.get(id).set(name, !producers || (known(name) && [...producers].some(p => p.startsWith('input:'))) ? 'any' : new Set(oldIn(defs, name) ?? []));
    if (producers) { for (const p of producers) p.startsWith('input:') ? toInput(p.slice(6), id, name) : edge(p, id, name); return; }
    if (isState(name)) {
      // Read from what another method stored.
      if ([...(state.written.get(stateKey(name)) ?? [])].some(u => u !== rootId)) edge(storeNode(name), id, name, 'state');
      return;
    }
    if (!isTemp(name)) pending.push({ id, name });
  };

  let result = null, failure = null, stream = false;
  const early = new Set();
  const resultNode = () => result ??= node({ label: 'result', kind: 'result', desc: `What ${root.qname} gives back.` });
  const failureNode = () => failure ??= node({ label: 'error', kind: 'error', desc: 'Every way this can fail ends here.' });

  // What a call is on this canvas: a block (fields for it) or null when its data passes straight through.
  // The checks of the branches around the step being drawn: [check, whether it holds there].
  const around_ = [...(options.checks ?? [])];
  // Which items of a list or dictionary this call can reach, given those checks.
  const reachable = held => {
    const left = held.items.filter(item => around_.every(([check, holds]) => { const is = checkItem(check, item, held); return is === null || is === holds; }));
    // Two keys for the same thing are one block that names both.
    const merged = new Map();
    for (const item of left.length ? left : held.items) {
      const key = (item.unit ?? item.library) + '|' + item.name, first = merged.get(key);
      if (!first) merged.set(key, { ...item });
      else if (item.key && first.key && !first.key.split(' or ').includes(item.key)) first.key += ' or ' + item.key;
    }
    return [...merged.values()];
  };
  const heldBlock = call => {
    const { held } = call, items = reachable(held), place = shown(held.place).replace(/^self\./, ''), by = [...(held.picks ?? []), ...held.by].map(shown);
    const decides = by.length ? ` Which one is decided by ${by.slice(0, 3).join(', ')}.` : '';
    const { told } = held, open = (held.open ? ' DeNest could not tell everything that is put in there.' : '') +
      (told ? ` ${told.from === 'developer' ? 'You said so' : 'Found by your coding agent'}; ${told.checked ? `${told.from === 'developer' ? 'the names are' : 'checked'} in the code${told.evidence.length ? ' at ' + told.evidence.slice(0, 2).join(', ') : ''}` : 'not confirmed in the code'}.` : '');
    if (items.length === 1) {
      const [item] = items, unit = graph.units.get(item.unit);
      // Told to be one function: a step like any other.
      if (told && unit && item.name === unit.name && !item.key) return { label: label(unit), room: unit.id, ref: `${unit.path}:${unit.start}`, engine: { unit: unit.id }, told, desc: `Runs ${unit.qname}.${open}`, uncertain: !told.checked || undefined };
      const title = (unit?.name === '__init__' || unit?.kind === 'class' ? 'create ' : '') + item.name + (item.key ? ` (${item.key})` : '');
      return { label: title, ...(told ? { told, uncertain: !told.checked || undefined } : {}), desc: `${unit ? `Runs ${unit.qname}` : `Hands work to ${item.library}`}, from ${place}${item.key ? `["${item.key}"]` : ''}.${open}`,
        ...(unit ? { room: unit.id, ref: `${unit.path}:${unit.start}`, engine: { unit: unit.id, named: true } } : { kind: 'library', library: item.library }) };
    }
    const each = held.each && !by.length;
    return { ...(told ? { told } : {}), label: `${place}: ${each ? 'each of' : held.each ? 'any of' : 'one of'} ${items.length}`, kind: 'region', group: 'choice', choice: { items, each, by, place }, uncertain: !each || undefined,
      desc: `${each ? 'Runs each of' : 'Can be'}: ${items.slice(0, 12).map(item => item.key ? `${item.key} (${item.name})` : item.name).join(', ')}${items.length > 12 ? ` +${items.length - 12}` : ''}.${decides}${open} Open it to see them.` };
  };
  const classify = (index, ownValue) => {
    const call = info.calls?.get(index);
    if (!call) return null;
    if (call.held) return heldBlock(call);
    if (call.only) {
      const { only } = call, unit = graph.units.get(only.unit);
      const made = unit && (unit.name === '__init__' || unit.kind === 'class');
      return unit ? { label: (made ? 'create ' : '') + only.name, room: unit.id, ref: `${unit.path}:${unit.start}`, engine: { unit: unit.id, named: true }, desc: `Runs ${unit.qname}.` }
        : { label: only.name, kind: 'library', library: only.library, desc: `Hands work to ${only.library}.` };
    }
    const method = lastName(call.target), target = String(call.target ?? '').replace(/^local:/, '');
    const ours = call.to.some(t => t !== rootId);
    if (isError(target) || (sideMethods.has(method) && !(ours && !target.includes('.'))) || (!ours && sideWork.test(target.replace(/#/g, '.'))) || sideCalls.test(target)) return null;
    // Small helpers count here: one that makes data (new_state()) is where that data comes from.
    const targets = call.to.filter(t => t !== rootId);
    // Calling a bare name (model(x)) cannot run some class's method found by name: that is an object call.
    const bareGuess = targets.length && !target.includes('.') && targets.every(t => {
      const unit = graph.units.get(t);
      return unit.kind === 'method' && !['__call__', 'forward', '__init__', 'constructor'].includes(unit.name);
    });
    if (targets.length && !bareGuess) {
      const unit = graph.units.get(targets[0]), likely = call.confidence !== 'proven' || targets.length > 1;
      if (ownSideWork.test(unit.qname)) { notShown.add(label(unit)); return null; }
      const name = unit.name === '__init__' || unit.name === 'constructor' ? 'create ' + (unit.qname.split('.').at(-2) ?? unit.name) : label(unit);
      return { label: name, room: targets[0], ref: `${unit.path}:${unit.start}`, engine: { unit: targets[0] }, ...(likely ? { uncertain: true } : {}),
        desc: targets.length > 1 ? 'One of: ' + targets.map(t => graph.units.get(t).qname).join(', ') : `Runs ${unit.qname}.` };
    }
    if ((call.to.length && !bareGuess) || plumbing.has(method) || dataMethods.has(method)) return null;
    const kind = call.missing ?? 'noise', base = target.replace(/^py:[^#]*#/, '').split('.')[0];
    if (kind.startsWith('library:')) return { label: shown(call.target), kind: 'library', library: kind.slice(8), desc: `Hands work to ${kind.slice(8)}.` };
    // An unfollowed call is a step when it is a plain function or a component (a parameter, an outside object or a
    // field of self/this); a method of a value this function made is data handling.
    if (kind === 'noise' && !dataMethods.has(base) && (/^(?:this|self)\./.test(target) || !target.includes('.') || !ownValue(base) || updateMethods.has(method)))
      return { label: shown(call.target), kind: 'component', desc: `Calls ${shown(call.target)}; DeNest could not follow it into project code.` };
    if (kind !== 'noise') return { label: shown(call.target), uncertain: true, desc: 'DeNest could not follow this call to project code.' };
    return null;
  };

  // Whether a project function changes the object it belongs to.
  const changesItself = id => {
    const unit = graph.units.get(id), walk = value => Array.isArray(value) && (isData(value) ? (value[0] === 'io' ? value[3] : value[2]).some(name => isState(plain(name))) : value.some(walk));
    return !!unit && walk(graph.files.get(unit.path)?.facts.shapes?.[unit.symbol]);
  };
  const callStep = (defs, index, allReads, allWrites, when, ending = false) => {
    // A value is this flow's own when a step made it, here or (inside a part of a function) one level up.
    const own = base => [...(defs.get(base) ?? [])].some(p => !p.startsWith('input:')) ||
      (!defs.has(base) && !!outer?.defs && [...(lookup(outer.defs, base) ?? [])].some(p => !String(p).startsWith('input:')));
    const fields = index === -1 ? null : classify(index, own) ?? (ending ? { label: shown(String(info.calls.get(index).target)), kind: 'component', desc: '' } : null);
    if (ending) Object.assign(fields, { kind: 'step', desc: 'Stops the flow here: nothing after it runs.' });
    // Context (config, a device) is not data; neither is the object a call is made on when nothing here made it.
    const callee = fields ? baseOf(String(info.calls.get(index)?.target ?? '').replace(/^local:/, '').replace(/^py:[^#]*#/, '')) : null;
    // A local function passed in (jvp(model_wrapper, …)) is not data: the block opens into it.
    const passed = fields ? allReads.map(name => nested.get(baseOf(name))).find(Boolean) : null;
    const reads = allReads.filter(name => {
      if (nested.has(baseOf(name))) return false;
      if (context.has(baseOf(name)) && !lookup(defs, name)?.size) { notShown.add(baseOf(name)); return false; }
      return !(callee && baseOf(name) === callee && !own(callee));
    });
    // open.start() changes what a step here made. On an object that came from outside, a call counts as changing it only
    // when it is known to, or is handed something a step made; else the next user would seem to get its data from here.
    const changes = name => {
      if (!fields || !name.startsWith('~') || own(baseOf(name)) || isState(plain(name))) return true;
      const call = info.calls.get(index), ran = (call?.to ?? []).filter(id => graph.units.has(id));
      return ran.length ? ran.some(changesItself) : updateMethods.has(lastName(call?.target ?? '')) || reads.some(read => [...(lookup(defs, read) ?? [])].some(p => !String(p).startsWith('input:')));
    };
    const writes = ending ? [] : allWrites.filter(changes);
    if (passed && fields && !fields.room) Object.assign(fields, { via: passed, label: `${fields.label} (${graph.units.get(passed).name})`,
      desc: `${fields.desc} Runs ${graph.units.get(passed).qname}, which is passed in.` });
    if (!fields || (!ending && !reads.length && !writes.some(w => !isTemp(w)) && fields.kind === 'component')) {
      if (fields) notShown.add(fields.label);
      // Pass-through: what it writes comes from whatever produced what it read.
      const producers = new Set();
      for (const name of reads) {
        const found = lookup(defs, name);
        if (found) for (const p of found) producers.add(p);
        else if (isState(name) && [...(state.written.get(stateKey(name)) ?? [])].some(u => u !== rootId)) producers.add(storeNode(name));
        else if (!isTemp(name) && !isState(name)) producers.add('input:' + baseOf(name));
      }
      // Reshaping a value in place (x = x.float()) keeps it the old one.
      for (const name of writes) write(defs, name, producers, reads.some(r => plain(r) === plain(name)));
      return null;
    }
    const { choice, ...shownFields } = fields;
    // Which call this block is, so a fact about it can be told: the place (a loop's variable stands for its list).
    const made = info.calls.get(index);
    const callOf = () => {
      const target = String(made.target ?? '').replace(/^local:/, '');
      const loop = (info.facts.refs ?? []).find(ref => ref[0] === 'assign' && ref[1] === root.symbol && ref[2] === target.split('.')[0] && /^(?:item|each):/.test(String(ref[4])));
      const place = made.held?.place ?? (loop ? loop[4].replace(/^\w+:/, '') : target);
      return { in: rootId, place, name: shown(place.replace(/^this\./, info.facts.lang === 'python' ? 'self.' : 'this.')), line: info.facts.refs[index]?.[3] ?? root.start };
    };
    const id = node({ ...shownFields, ...(made && !made.only && typeof index === 'number' && typeof made.target === 'string' ? { call: callOf() } : {}), ...(when ? { when } : {}) });
    readsOf.set(id, reads);
    for (const name of reads) read(defs, id, name);
    // Its inside: one block per item, each with the same data, opening into that item's own steps.
    if (choice) {
      const arms = choice.items.slice(0, 12).map((item, i) => {
        const key = `${index}/${id}/${i}`;
        info.calls.set(key, { to: item.unit ? [item.unit] : [], confidence: 'proven', target: item.name, missing: item.unit ? null : 'library:' + item.library, only: item });
        return [key, ['io', key, reads, writes]];
      });
      regions.push({ id, defs: copy(defs), choice: true, list: [['if', [], arms, arms.map(() => 'one'), choice.items.slice(0, 12).map((item, i) => item.key ?? `${choice.each ? 'item' : 'option'} ${i + 1}`), choice.each ? `${choice.place}: each one runs` : choice.by.length ? `decided by ${choice.by.slice(0, 2).join(', ')}` : `one of ${choice.place}`]] });
    }
    for (const name of writes) write(defs, name, [id]);
    return id;
  };

  // Functions defined inside this one, by name.
  const nested = new Map([...graph.units.values()].filter(u => u.path === root.path && u.qname.startsWith(root.qname + '.') && !u.qname.slice(root.qname.length + 1).includes('.'))
    .map(u => [u.name, u.id]));
  // Context: names read by many steps of the whole function and never made by one (config, accelerator, logger).
  const context = options.context ?? (() => {
    const reads = new Map(), made = new Set();
    const visit = value => {
      if (!Array.isArray(value)) return;
      if (isData(value)) {
        const [r, w] = value[0] === 'io' ? [value[2], value[3]] : [value[1], value[2]];
        for (const name of r) if (!isTemp(name) && !isState(name)) reads.set(baseOf(name), (reads.get(baseOf(name)) ?? 0) + 1);
        for (const name of w) if (!isTemp(name)) made.add(baseOf(name));
        return;
      }
      value.forEach(visit);
    };
    visit(shape);
    const named = /^(?:config|cfg|conf|args|opts|options|settings|params|hparams|accelerator|logger|log|device|dtype|torch|np|numpy|F|nn|math|os|sys|json|time|random)$/;
    return new Set([...reads, ...[...made].map(name => [name, 0])].filter(([name, n]) => n >= 6 && !made.has(name) || named.test(name) || timerName.test(name)).map(([name]) => name));
  })();

  // Items of a shape, with each call paired with the data that follows it.
  const paired = items => {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i], next = items[i + 1];
      const io = Array.isArray(next) && next[0] === 'io' && (next[1] === item || next[1] === item?.[1]) ? next : null;
      if (typeof item === 'number' || typeof item === 'string') { out.push({ call: item, reads: io?.[2] ?? [], writes: io?.[3] ?? [] }); if (io) i++; continue; }
      if (Array.isArray(item) && item[0] === 'cb') { out.push({ call: item[1], reads: io?.[2] ?? [], writes: io?.[3] ?? [], body: item[2] }); if (io) i++; continue; }
      if (Array.isArray(item) && item[0] === 'io') { out.push({ call: -1, reads: item[2], writes: item[3] }); continue; }
      out.push(item);
    }
    return out;
  };

  // Regions: when this level would hold too many blocks, its biggest loop bodies and branches (not the whole level)
  // become one block each, largest first.
  const chosen = new Set();
  const isBlock = index => !!classify(index, () => false);
  const count = list => paired(list).reduce((sum, item) => sum + countItem(item), 0);
  const inner = item => item.call !== undefined ? (item.body ? [item.body] : []) : item[0] === 'loop' ? [item[3]] : item[0] === 'if' ? item[2] : item[0] === 'try' ? [item[1], ...item[2]] : item[0] === 'par' ? [item[1]] : [];
  const countItem = item => (item.call !== undefined && item.call !== -1 && isBlock(item.call) ? 1 : 0) + inner(item).reduce((sum, list) => sum + (chosen.has(list) ? 1 : count(list)), 0);
  {
    const candidates = [];
    const collect = (list, inside) => { for (const item of paired(list)) for (const sub of inner(item)) { candidates.push({ list: sub, inside }); collect(sub, [...inside, sub]); } };
    collect(shape, []);
    // story: on the top level, a part that holds most of the steps is what the flow is about. It is shown there, not
    // tucked into one block, as long as the level stays under twice its usual size.
    const whole = count(shape), shown = story && whole <= maxBlocks * 2 && candidates.some(c => count(c.list) > whole / 2);
    for (let total = whole; total > maxBlocks && !shown;) {
      let best = null, bestSize = 0;
      for (const c of candidates) {
        if (chosen.has(c.list) || c.inside.some(list => chosen.has(list))) continue;
        const size = count(c.list);
        if (size >= 3 && size <= total * 0.8 && size > bestSize) { best = c; bestSize = size; }
      }
      if (!best) break;
      chosen.add(best.list);
      total = count(shape);
    }
  }
  // What a region reads from before it and writes for after it.
  const regionData = list => {
    const written = new Set(), reads = [], writes = [], receivers = [];
    const visit = items => {
      for (const item of paired(items)) {
        const callee = item.call !== undefined && item.call !== -1 ? baseOf(String(info.calls?.get(item.call)?.target ?? '').replace(/^local:/, '').replace(/^py:[^#]*#/, '')) : null;
        const all = (item.call !== undefined ? item.reads : item[0] === 'op' ? item[1] : ['ret', 'yield'].includes(item[0]) ? item[1] ?? [] : []).filter(name => !context.has(baseOf(name)));
        const r = all.filter(name => baseOf(name) !== callee);
        // The object a method is called on: data only when a step made it (null_caption_embs.repeat()), decided below.
        for (const name of all) if (baseOf(name) === callee && !isTemp(name) && !isState(name) && !written.has(baseOf(name)) && !receivers.includes(plain(name))) receivers.push(plain(name));
        const w = item.call !== undefined ? item.writes : item[0] === 'op' ? item[2] : [];
        for (const name of r) if (!isTemp(name) && !written.has(baseOf(name)) && !reads.includes(plain(name))) reads.push(plain(name));
        for (const name of w) if (!isTemp(name)) { written.add(baseOf(name)); if (!writes.includes(plain(name))) writes.push(plain(name)); }
        inner(item).forEach(visit);
      }
    };
    visit(list);
    // All of them: a long loop reads and writes many names, and the one a later step needs may come last.
    return { reads, writes, receivers };
  };
  const regionStep = (list, defs, when, title, whole) => {
    const data = regionData(list), writes = data.writes;
    const reads = [...data.reads, ...data.receivers.filter(name => !data.reads.includes(name) && [...(lookup(defs, name) ?? [])].some(p => !p.startsWith('input:')))];
    // The kind of group it stands for: a loop's body, one path of an either/or, work that may fail, or a plain part.
    const group = whole?.[0]?.[0] === 'loop' ? 'loop' : title === 'try' ? 'try' : title === 'together' ? 'together' : /^(?:if |else if |case |otherwise|if it fails)/.test(title) ? 'path' : 'plain';
    const id = node({ label: title, kind: 'region', group, desc: 'A part of this function; open it to see its steps.', ...(when ? { when } : {}) });
    regions.push({ id, list: whole ?? list, defs: copy(defs), checks: [...around_] });
    readsOf.set(id, reads);
    for (const name of reads) read(defs, id, name);
    // A part that gives the result, or part of it, leads to the end of the flow.
    const gives = items => paired(items).some(item => item.call === undefined && (item[0] === 'yield' || (item[0] === 'ret' && item[1]?.length)) || (item.call === undefined && inner(item).some(gives)));
    if (gives(list)) edge(id, resultNode(), '');
    // A part may write a name on some of its paths only, so the old value may still be there after it.
    for (const name of writes) write(defs, name, [id], true);
    return id;
  };
  // whole: what the region's inside shows; for a loop body, the loop itself, so its frame and the values that go
  // around again appear inside too.
  const run = (list, defs, when, cond, title, whole) => chosen.has(list) ? (regionStep(list, defs, when, title, whole), true) : seq(list, defs, when, cond);

  // How a loop body first changes a name: 'new' when every round starts by giving it a new value, otherwise 'other'
  // (changed in place, or only in some rounds, inside a branch or an inner loop), or null when it never changes it.
  const writesName = (value, name) => Array.isArray(value) && (isData(value)
    ? (value[0] === 'io' ? value[3] : value[0] === 'op' ? value[2] : []).some(w => baseOf(w) === name)
    : value.some(x => writesName(x, name)));
  const firstWrite = (items, name) => {
    for (const item of items ?? []) {
      if (!Array.isArray(item)) continue;
      if (isData(item)) {
        const written = (item[0] === 'io' ? item[3] : item[0] === 'op' ? item[2] : []).find(w => baseOf(w) === name);
        if (written) return written.startsWith('~') || plain(written).includes('.') ? 'other' : 'new';
        continue;
      }
      if (writesName(item, name)) return 'other';
    }
    return null;
  };

  // Either/or work as groups: one over all its paths (when two or more paths hold steps) and one per path holding two or
  // more steps (a single step shows its condition on itself).
  const branchGroups = (arms, label, kind) => {
    // The function's result and error ends are shared by every path: they stay outside.
    const ends = new Set(level.nodes.filter(n => n.kind === 'result' || n.kind === 'error').map(n => n.id));
    for (const arm of arms) arm.members = arm.members.filter(id => !ends.has(id));
    const filled = arms.filter(arm => arm.members.length), all = [...new Set(filled.flatMap(arm => arm.members))];
    if (all.length < 2) return;
    const parent = filled.length > 1 ? builder.groupId() : null;
    if (parent) level.groups.push({ id: parent, kind, label, members: all,
      desc: kind === 'try' ? 'Tries the first steps; the others run if they fail.' : `Which path runs ${label}.` });
    for (const arm of filled) if (arm.members.length > 1 || parent) level.groups.push({ id: builder.groupId(), kind: 'path', label: arm.text, members: arm.members,
      ...(parent ? { parent } : {}), desc: arm.text === 'otherwise' ? 'Runs when no other path does.' : arm.text === 'tries' ? 'Runs first.' : arm.text === 'if it fails' ? 'Runs if the steps before fail.' : `Runs only ${arm.text}.` });
  };

  // Runs a sequence; returns whether it can continue past its end (false after a return or raise).
  const seq = (items, defs, when, cond) => {
    for (const item of paired(items)) {
      const before = level.nodes.length;
      if (item.call !== undefined) {
        const ending = item.call !== -1 && !info.calls.get(item.call)?.to?.length && endsFlow.test(String(info.calls.get(item.call)?.target ?? '').replace(/^(?:local|py):/, '').replace('#', '.'));
        const made = callStep(defs, item.call, item.reads, item.writes, when, ending);
        if (ending) { stops.add(made); edge(made, failureNode(), '', 'fail', { condition: cond?.text ?? '' }); return false; }
        if (item.body && !run(item.body, defs, when, cond, 'callback')) return false;
        continue;
      }
      switch (item[0]) {
        case 'op': callStep(defs, -1, item[1], item[2], when); break;
        case 'ret': {
          const names = item[1] ?? [];
          if (names.length) { const end = resultNode(); for (const name of names) read(defs, end, name); }
          // Ends here without handing on any data of the flow: said on the result, so the way out is not lost.
          else if (cond?.text && !options.items) early.add(cond.text.replace(/^(?:else if|if) /, ''));
          return false;
        }
        case 'yield': {
          const end = resultNode();
          if (!stream) { stream = true; level.nodes.find(n => n.id === end).desc = `What ${root.qname} gives back, piece by piece while it runs.`; }
          for (const name of item[1] ?? []) read(defs, end, name);
          break;
        }
        case 'raise': {
          const end = failureNode(), deciders = cond ? cond.names.flatMap(n => [...(lookup(defs, n) ?? [])]).filter(p => !p.startsWith('input:')) : [];
          const from = deciders.length ? deciders : level.nodes.slice(0, before).filter(n => n.kind !== 'error' && n.kind !== 'result').slice(-1).map(n => n.id);
          for (const p of from) edge(p, end, '', 'fail', { condition: cond?.text ?? '' });
          return false;
        }
        case 'if': {
          const names = item[1] ?? [], out = new Map(), labels = item[3] ?? [], checks = item[4] ?? [];
          let continues = false;
          const paths = [], arms = [], choice = {};
          item[2].forEach((arm, i) => {
            const said = labels[i] === 'one' ? checks[i] : checkText(checks[i]);
            const text = labels[i] === 'one' ? said : labels[i] === 'else' ? 'otherwise' : `${labels[i] === 'case' ? 'case' : labels[i] === 'elif' ? 'else if' : 'if'} ${said || (labels[i] === 'case' ? names.map(shown).join(', ') : names.length ? `… (${names.map(shown).join(', ')})` : '…')}`.trim();
            const armDefs = copy(defs), from = level.nodes.length, depthBefore = around_.length;
            if (labels[i] !== 'one') around_.push(...checks.slice(0, i).filter(Boolean).map(check => [check, false]), ...(checks[i] ? [[checks[i], true]] : []));
            const here = { of: choice };
            trail.push(here);
            const goesOn = run(arm, armDefs, text, { names, text }, text);
            trail.pop(); here.ends = !goesOn;
            around_.length = depthBefore;
            if (goesOn) { paths.push(armDefs); continues = true; }
            arms.push({ text, members: level.nodes.slice(from).map(n => n.id) });
          });
          const asked = [...new Set(checks.flatMap(checkNames))];
          const on = checks.length && checks.slice(0, -1).every(Boolean) && asked.length ? asked : names;
          branchGroups(arms, item[5] ? item[5] : on.length ? `depends on ${on.map(shown).join(', ')}` : 'depends on a condition', 'branch');
          if (item[2].length < 2 || item[2].some(arm => !arm.length)) { paths.push(copy(defs)); continues = true; }
          // A name only some paths make (if prompt is None: prompt = [""]) still comes from outside on the others.
          const made = new Set(paths.flatMap(p => [...p.keys()]).filter(key => !key.startsWith('old:')));
          for (const p of paths) for (const name of made) if (!p.has(name) && !lookup(p, name) && !isTemp(name) && !isState(name) && !name.includes('.')) p.set(name, new Set(['input:' + name]));
          for (const p of paths) merge(out, p);
          if (!continues) return false;
          defs.clear(); merge(defs, out);
          break;
        }
        case 'loop': {
          const startDefs = copy(defs), first = level.nodes.length, pendingFrom = pending.length;
          // A for-each loop reads the list it goes through once, at the start. When its body gives that name to a
          // new value (prompts = [] inside `for prompt in prompts`), the new value does not feed the next round.
          // Adding to the same list (items.append with no reset first) does, so that still goes around.
          const once = item[1] === 'each' || (item[1] === 'for' && info.facts.lang === 'python');
          const reset = new Set(once ? (item[2] ?? []).map(baseOf).filter(name => firstWrite(item[3], name) === 'new') : []);
          const what = checkText(item[4]) || (item[2] ?? []).map(shown).join(', ');
          const title = item[1] === 'while' ? (what ? `↻ while ${what}` : '↻ repeats') : what ? `↻ for each ${what}` : '↻ for each item';
          const round = {};
          for (const key of [...defs.keys()]) if (!key.startsWith('old:')) defs.set('old:' + key, new Set([...(defs.get('old:' + key) ?? []), round]));
          run(item[3], defs, when, cond, title.replace(/^↻ /, ''), [item]);
          // A result given piece by piece belongs to the whole flow, not to the loop that fills it.
          const members = level.nodes.slice(first).map(n => n.id).filter(id => !(stream && id === result)), inLoop = new Set(members);
          if (members.length) {
            // A value a later step of the loop writes and an earlier one reads goes around again.
            for (const id of members) for (const name of readsOf.get(id) ?? []) {
              if (reset.has(baseOf(name))) continue;
              // Made earlier in the same round: the previous round's value never gets here.
              const carried = carriedInto.get(id)?.get(name);
              if (carried && carried !== 'any' && !carried.has(round)) continue;
              for (const p of lookup(defs, name) ?? []) if (inLoop.has(p) && order.get(p) >= order.get(id)) edge(p, id, name, 'loop');
            }
            // A read the loop itself answers (on later rounds): in a function it is only that; inside a region the
            // first round's value may come from one level up, so it stays an input, marked as going around too.
            for (let i = pending.length - 1; i >= pendingFrom; i--) {
              const { id, name } = pending[i];
              if (reset.has(baseOf(name))) continue;
              if (inLoop.has(id) && [...(lookup(defs, name) ?? [])].some(p => inLoop.has(p))) {
                if (options.items) pending[i].around = true; else pending.splice(i, 1);
              }
            }
            level.groups.push({ id: builder.groupId(), kind: 'loop', members, label: title,
              desc: item[1] === 'while' ? `Repeats ${what ? 'while ' + what : 'until it stops'}.` : `Repeats ${what ? 'for each item of ' + what : 'for each item'}.` });
          }
          merge(defs, startDefs);
          break;
        }
        case 'try': {
          const startDefs = copy(defs), from = level.nodes.length, choice = {}, body = { of: choice };
          trail.push(body);
          const ok = run(item[1], defs, when, cond, 'try');
          trail.pop(); body.ends = !ok;
          const arms = [{ text: 'tries', members: level.nodes.slice(from).map(n => n.id) }];
          for (const handler of item[2]) {
            const h = copy(startDefs), start = level.nodes.length;
            const here = { of: choice };
            trail.push(here);
            const goesOn = run(handler, h, 'if it fails', cond, 'if it fails');
            trail.pop(); here.ends = !goesOn;
            if (goesOn) merge(defs, h);
            arms.push({ text: 'if it fails', members: level.nodes.slice(start).map(n => n.id) });
          }
          branchGroups(arms, 'may fail', 'try');
          if (!ok && !item[2].length) return false;
          break;
        }
        case 'par': {
          const first = level.nodes.length;
          trail.push({ together: true });
          run(item[1], defs, when, cond, 'together');
          trail.pop();
          const members = level.nodes.slice(first).map(n => n.id);
          if (members.length > 1) level.groups.push({ id: builder.groupId(), kind: 'together', label: '∥ runs together', members, desc: 'These steps run at the same time.' });
          break;
        }
        default: break;
      }
    }
    return true;
  };

  const defs = new Map();
  if (outer) for (const name of outer.names ?? []) defs.set(name, new Set(['input:' + name]));
  seq(shape, defs);

  // Reads nothing here wrote: parameters and outside values. Context read by many blocks (config, device) is not drawn.
  // A name this function fills in place (samples.append) and does not take as a parameter was made here from a plain
  // value (samples = []), which the reader does not record: it is not an input.

  const filled = new Set();
  if (!options.items) {
    const visit = value => {
      if (!Array.isArray(value)) return;
      if (isData(value)) { for (const name of value[0] === 'io' ? value[3] : value[2]) if (name.startsWith('~')) filled.add(baseOf(name)); return; }
      value.forEach(visit);
    };
    visit(shape);
  }
  const madeHere = name => filled.has(baseOf(name)) && !params.has(baseOf(name)) && !isState(name);
  const around = new Set(pending.filter(p => p.around).map(p => baseOf(p.name)));
  for (const p of pending) if ((!p.around || around.has(baseOf(p.name))) && !madeHere(p.name)) toInput(baseOf(p.name), p.id, p.name);
  const sameReaders = new Map();
  for (const [name, readers] of inputs) {
    if (context.has(name)) { notShown.add(name); continue; }
    // Inside a region each input keeps its own end, so it can point at its own source one level up.
    const key = options.items ? name : [...readers.keys()].sort().join(',');
    if (!sameReaders.has(key)) sameReaders.set(key, []);
    sameReaders.get(key).push([name, readers]);
  }
  // An outside value most blocks of this level read (a scale, a batch's info) is listed, not drawn.
  for (const [key, group] of [...sameReaders]) {
    const readers = new Set(group.flatMap(([, r]) => [...r.keys()]));
    // Only when it came from plain code one level up (a scale from config), not from a step there (x_t).
    const fromStep = group.some(([name]) => [...((outer?.defs && lookup(outer.defs, name)) ?? [])].some(p => !String(p).startsWith('input:')));
    // Inside a part of a function (a loop's body), data that came into the function (its inputs) is drawn too, as a
    // dotted end to that input: the prompt a loop works through comes in somewhere. Names the outer level does not
    // know at all are not drawn there.
    const fromInput = !!outer?.defs && group.some(([name]) => params.has(name) || [...(lookup(outer.defs, name) ?? [])].some(p => String(p).startsWith('input:')));
    // Never the only thing a step works on: hiding that would leave the step without its data, or drop it.
    const otherwiseFed = [...readers].every(id => level.edges.some(e => e.to === id && e.kind !== 'loop') ||
      [...sameReaders].some(([other, list]) => other !== key && list.some(([, r]) => r.has(id))));
    if ((readers.size > 3 || (options.items && !fromInput)) && !fromStep && otherwiseFed && !options.choice) { for (const [name] of group) notShown.add(name); sameReaders.delete(key); }
  }
  for (const group of sameReaders.values()) {
    const names = group.map(([name]) => name);
    const id = node({ label: names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '), kind: 'input', names,
      ...(names.every(name => around.has(name)) ? { around: true } : {}),
      desc: (levelKey === 'root' ? 'Input: ' : 'Comes in from one level up: ') + names.join(', ') + '.' });
    for (const [, readers] of group) for (const [reader, list] of readers) for (const n of list) edge(id, reader, n);
  }
  if (early.size && result) level.nodes.find(n => n.id === result).desc += ` It also ends early: ${[...early].slice(0, 3).map(text => 'if ' + text).join('; ')}.`;
  // The same step on both sides of a switch (same name, same data in and out) is one block, and so are identical
  // inputs or dotted ends. Steps that take different data are different steps, and both stay.
  const signature = n => {
    const outs = level.edges.filter(e => e.from === n.id).map(e => e.to + ':' + e.names.join(',')).sort().join('|');
    const ins = n.kind === 'input' ? '' : level.edges.filter(e => e.to === n.id && e.kind !== 'loop').map(e => e.from + ':' + [...e.names].sort().join(',')).sort().join('|');
    return [n.kind, n.label, n.room ?? '', n.group === 'choice' ? n.desc : '', ins, n.kind === 'input' ? level.edges.filter(e => e.from === n.id).map(e => e.to).sort().join('|') : outs].join('#');
  };
  for (let changed = true; changed;) {
    changed = false;
    const seen = new Map();
    for (const n of level.nodes) {
      if (n.kind === 'region' || n.kind === 'result' || n.kind === 'error') continue;
      const key = signature(n), first = seen.get(key);
      if (!first) { seen.set(key, n); continue; }
      if (first.when !== n.when) first.when = first.when && n.when ? 'either way' : undefined;
      for (const g of level.groups) if (g.kind === 'path' && g.members.includes(first.id) && !g.members.includes(n.id)) g.members = g.members.filter(m => m !== first.id);
      // Keep what fed the dropped copy: it now feeds the kept one.
      for (const e of level.edges.filter(e => e.to === n.id)) for (const name of e.names.length ? e.names : ['']) edge(e.from, first.id, name, e.kind, e.condition ? { condition: e.condition } : {});
      level.edges = level.edges.filter(e => e.from !== n.id && e.to !== n.id);
      level.nodes = level.nodes.filter(m => m.id !== n.id);
      for (const g of level.groups) g.members = g.members.filter(m => m !== n.id);
      changed = true;
      break;
    }
  }
  // Blocks with no data in or out are side work: left out and listed.
  const linked = new Set(level.edges.flatMap(e => [e.from, e.to]));
  // The project's own functions are steps even when no data shows them in place, while the level stays readable.
  let room = maxBlocks + 2 - linked.size;
  const dropped = new Set(level.nodes.filter(n => !linked.has(n.id) && n.kind !== 'result' && !(options.choice && n.kind !== 'input') && !((n.room || n.kind === 'region') && room-- > 0)).map(n => n.id));
  for (const n of level.nodes) if (dropped.has(n.id)) notShown.add(n.label);
  level.nodes = level.nodes.filter(n => !dropped.has(n.id));
  for (const g of level.groups) g.members = g.members.filter(m => !dropped.has(m));
  // Order: a step whose data leads nowhere, or that nothing leads to, is joined to the step after or before it, so the
  // flow can be followed from start to end. Never between two paths of one choice, or work that runs together.
  if (!options.choice) {
    const steps = level.nodes.filter(n => !['input', 'result', 'error', 'store'].includes(n.kind)).sort((a, b) => order.get(a.id) - order.get(b.id)), at = n => trails.get(n.id) ?? [];
    const apart = (a, b) => at(a).some(x => at(b).some(y => x.together ? x === y : x.of === y.of && x !== y));
    const follows = (a, b) => !apart(a, b) && at(a).every(arm => !arm.ends || at(b).includes(arm));
    const leads = e => !['loop', 'state', 'fail'].includes(e.kind);
    // A flow that gives nothing back still has an end.
    if (levelKey === 'root' && !result && steps.length > 1 && steps.some(n => !at(n).some(arm => arm.ends))) {
      const end = resultNode();
      Object.assign(level.nodes.find(n => n.id === end), { label: 'done', desc: `${root.qname} is finished here. It gives nothing back.` });
    }
    steps.forEach((n, i) => {
      if (stops.has(n.id) || level.edges.some(e => e.from === n.id && leads(e))) return;
      const later = steps.slice(i + 1).filter(m => follows(n, m)), next = later[0];
      // The next step may be a way out that only sometimes runs: the usual way on is shown too.
      const usual = later.find(m => !at(m).some(arm => arm.ends && !at(n).includes(arm)));
      if (next) edge(n.id, next.id, '', 'order');
      if (usual && usual !== next) edge(n.id, usual.id, '', 'order');
      // A choice right after it: the first step of each path.
      const path = next && at(next).find(arm => arm.of && !at(n).includes(arm)), seen = new Set([path]);
      if (path) for (const m of later) {
        const other = at(m).find(arm => arm.of === path.of);
        if (other && !seen.has(other)) { seen.add(other); edge(n.id, m.id, '', 'order'); }
      }
      if (!usual && result && !at(n).some(arm => arm.ends)) edge(n.id, result, '', 'order');
    });
    steps.forEach((n, i) => {
      if (!i || n.kind === 'library' || level.edges.some(e => e.to === n.id && e.kind !== 'loop')) return;
      const before = steps.slice(0, i).reverse().find(m => follows(m, n));
      if (before) edge(before.id, n.id, '', 'order');
    });
  }
  level.groups = level.groups.filter(g => g.members.length);
  for (const g of level.groups.filter(g => g.kind === 'branch' || g.kind === 'try')) if (g.members.length < 2) g.dropped = true;
  level.groups = level.groups.filter(g => !g.dropped && !(g.kind === 'path' && (level.groups.some(p => p.id === g.parent && p.dropped) || (!g.parent && g.members.length < 2) || (g.parent && !level.groups.some(p => p.id === g.parent)))));
  // Stable keys, so the developer's changes (names, looks, folding) find their block or group again on a new map.
  const seenKeys = new Map(), stable = base => { const n = (seenKeys.get(base) ?? 0) + 1; seenKeys.set(base, n); return n > 1 ? base + '#' + n : base; };
  for (const n of level.nodes) n.key = stable(n.room ? 'unit:' + n.room : n.kind === 'store' ? 'state:' + n.state : n.kind === 'input' ? 'input:' + (n.names ?? [n.label]).join(',') : `${n.kind}:${n.label}`);
  for (const g of level.groups) g.key = stable(`group:${g.kind}:${g.label}`);
  for (const e of level.edges) e.label = e.names.slice(0, 3).join(', ') + (e.names.length > 3 ? ` +${e.names.length - 3}` : '');
  for (const n of level.nodes) {
    n.ins = [...new Set(level.edges.filter(e => e.to === n.id).map(e => e.label))];
    n.outs = [...new Set(level.edges.filter(e => e.from === n.id).map(e => e.label))];
  }
  level.notShown = [...notShown].slice(0, 40);
  const nameOf = id => String(level.nodes.find(m => m.id === id)?.label ?? '').replace(/^← /, '').replace(/ ↗$/, '');

  // Inner levels. Dotted ends: an input points at the block one level up that feeds it, the result (or the data a
  // region hands on) at the blocks that use it.
  const portals = (innerLevel, n, innerDefs) => {
    const feeders = level.edges.filter(e => e.to === n.id), users = level.edges.filter(e => e.from === n.id && e.kind !== 'loop');
    for (const m of innerLevel.nodes) {
      if (m.kind !== 'input') continue;
      const from = feeders.find(e => e.names.includes(m.label)) ?? feeders.find(e => e.names.some(x => baseOf(x) === m.label));
      if (from) {
        Object.assign(m, { kind: 'portal', portal: 'in', data: m.label, from: nameOf(from.from), link: { level: levelKey, node: from.from },
          desc: `${m.label} comes in from ${nameOf(from.from)}, one level up.` });
        continue;
      }
      if (n.kind === 'region') continue;
      // Named differently by the caller, or a default nobody passes: which block made it is not known, so the end
      // leads to the call itself rather than to a guess.
      Object.assign(m, { kind: 'portal', portal: 'in', data: m.label, from: nameOf(n.id), link: { level: levelKey, node: n.id },
        desc: `${m.label} comes in where ${nameOf(n.id)} is called, one level up.` });
    }
    for (const m of [...innerLevel.nodes]) if (m.kind === 'input' && m.around) {
      innerLevel.nodes = innerLevel.nodes.filter(x => x.id !== m.id);
      innerLevel.edges = innerLevel.edges.filter(e => e.from !== m.id);
    }
    if (n.kind === 'region' && innerDefs) {
      for (const use of users) {
        // Any item of a list or dictionary gives the result, whatever it is called outside.
        const sources = n.group === 'choice' ? new Set(innerLevel.nodes.filter(m => !m.portal && m.kind !== 'input').map(m => m.id)) : new Set(use.names.flatMap(name => [...(innerDefs.get(name) ?? innerDefs.get(baseOf(name)) ?? [])])
          .filter(p => !p.startsWith('input:') && innerLevel.nodes.some(m => m.id === p)));
        if (!sources.size) continue;
        const id = builder.nodeId();
        innerLevel.nodes.push({ id, kind: 'portal', portal: 'out', label: nameOf(use.to) + ' ↗', link: { level: levelKey, node: use.to },
          desc: `${use.label || 'This'} goes to ${nameOf(use.to)}, one level up.`, ins: [use.label], outs: [] });
        for (const p of sources) innerLevel.edges.push({ id: builder.edgeId(), from: p, to: id, kind: 'cross', names: use.names, label: use.label });
      }
    } else if (users.length) {
      const end = innerLevel.nodes.find(m => m.kind === 'result');
      if (end) Object.assign(end, { kind: 'portal', portal: 'out', label: nameOf(users[0].to) + ' ↗', link: { level: levelKey, node: users[0].to },
        desc: `The result goes to ${users.map(e => nameOf(e.to)).join(', ')}, one level up.` });
    }
    // Two inputs fed by the same block one level up become one dotted end.
    const ends = new Map();
    for (const m of [...innerLevel.nodes]) {
      if (m.portal !== 'in') continue;
      const first = ends.get(m.link.node);
      if (!first) { ends.set(m.link.node, m); continue; }
      first.data = [first.data, m.data].filter(Boolean).join(', ');
      for (const e of innerLevel.edges) if (e.from === m.id) e.from = first.id;
      innerLevel.nodes = innerLevel.nodes.filter(x => x.id !== m.id);
    }
    for (const m of innerLevel.nodes) if (m.portal === 'in') {
      const names = String(m.data ?? '').split(', ').filter(Boolean);
      m.label = '← ' + (names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ') || m.from);
      m.desc = `${m.data} comes in from ${m.from}, one level up.`;
    }
    for (const e of innerLevel.edges) if (innerLevel.nodes.find(m => m.id === e.from)?.portal || innerLevel.nodes.find(m => m.id === e.to)?.portal) e.kind = 'cross';
    for (const m of innerLevel.nodes) m.outs = [...new Set(innerLevel.edges.filter(e => e.from === m.id).map(e => e.label))];
  };
  for (const region of regions) {
    const n = level.nodes.find(m => m.id === region.id);
    if (!n) continue;
    const key = 'sub:' + n.id, before = new Set(Object.keys(floors));
    budget.floors--;
    const innerLevel = logicFloor(graph, rootId, { ...options, story: false, context, items: region.list, checks: region.checks ?? [], choice: region.choice, levelKey: key, outer: { names: [], defs: region.defs } });
    if (!innerLevel || !innerLevel.nodes.some(m => !['input', 'result', 'error'].includes(m.kind))) {
      // Levels built inside a region that is dropped go with it.
      for (const k of Object.keys(floors)) if (!before.has(k)) delete floors[k];
      level.nodes = level.nodes.filter(m => m.id !== n.id);
      level.edges = level.edges.filter(e => e.from !== n.id && e.to !== n.id);
      for (const g of level.groups) g.members = g.members.filter(m => m !== n.id);
      level.groups = level.groups.filter(g => g.members.length);
      continue;
    }
    portals(innerLevel, n, innerLevel.defs);
    delete innerLevel.defs;
    n.child = key;
    floors[key] = { nodes: [], edges: [], groups: [], layers: { logic: innerLevel }, logicOnly: true };
  }
  if (depth > 0) for (const n of level.nodes) {
    const opens = n.room ?? n.via;
    if (!opens || budget.floors <= 0) continue;
    budget.floors--;
    const key = 'sub:' + n.id, before = new Set(Object.keys(floors));
    const innerLevel = logicFloor(graph, opens, { ...options, context: undefined, items: undefined, checks: undefined, choice: undefined, depth: depth - 1, levelKey: key, outer: null });
    if (!innerLevel || innerLevel.nodes.filter(m => m.kind !== 'input' && m.kind !== 'result').length < 2) {
      for (const k of Object.keys(floors)) if (!before.has(k)) delete floors[k];
      continue;
    }
    delete innerLevel.defs;
    portals(innerLevel, n, null);
    n.child = key;
    floors[key] = { nodes: [], edges: [], groups: [], layers: { logic: innerLevel }, logicOnly: true };
  }
  level.defs = defs;
  // The function this level belongs to (a region's is the function it is part of), for naming its blocks.
  level.unit = rootId;
  return level;
}
