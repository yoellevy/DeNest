// Pure graph helpers shared by the page, the CLI scripts and the tests.

export const ROOT = 'root';
const KINDS = ['nodes', 'edges', 'groups'];

export function clone(x) {
  return structuredClone(x);
}

export function emptyGraph(id = 'v1') {
  return { id, parent: null, author: 'claude', nodes: [], edges: [], groups: [], subgraphs: {}, notes: [] };
}

export function getLevel(graph, levelKey) {
  if (levelKey === ROOT) return graph;
  return graph?.subgraphs?.[levelKey] ?? null;
}

export function levelKeys(graph) {
  return [ROOT, ...Object.keys(graph.subgraphs ?? {})];
}

// The layers drawn over a level besides Calls (for now: flow), each with its own boxes, lines and frames.
export const layersOf = level => Object.values(level?.layers ?? {}).filter(layer => layer && typeof layer === 'object');

export function allIds(graph) {
  const ids = new Set();
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    for (const kind of KINDS) for (const item of level[kind] ?? []) ids.add(item.id);
    for (const layer of layersOf(level)) for (const kind of KINDS) for (const item of layer[kind] ?? []) ids.add(item.id);
  }
  for (const note of graph.notes ?? []) ids.add(note.id);
  return ids;
}

export function nextId(prefix, taken) {
  let i = 1;
  while (taken.has(prefix + i)) i++;
  return prefix + i;
}

export function levelOfNode(graph, nodeId) {
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    if ((level.nodes ?? []).some((n) => n.id === nodeId)) return key;
    if (layersOf(level).some(layer => (layer.nodes ?? []).some((n) => n.id === nodeId))) return key;
  }
  return null;
}

export function levelPath(graph, levelKey) {
  const path = [];
  const seen = new Set();
  let key = levelKey;
  while (key && key !== ROOT && !seen.has(key)) {
    seen.add(key);
    path.unshift(key);
    key = levelOfNode(graph, key.slice(4));
  }
  path.unshift(ROOT);
  return path;
}

export function findItem(graph, levelKey, kind, id) {
  return getLevel(graph, levelKey ?? ROOT)?.[`${kind}s`]?.find((x) => x.id === id) ?? null;
}

export function flowComponents(nodes,edges) {
  const neighbors=new Map(nodes.map(node=>[node.id,[]]));
  for(const {from,to} of edges) {
    if(!neighbors.has(from)||!neighbors.has(to)||from===to)continue;
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }
  const seen=new Set(),components=[];
  for(const id of neighbors.keys()) {
    if(seen.has(id))continue;
    const component=new Set([id]);
    for(const node of component)for(const neighbor of neighbors.get(node))component.add(neighbor);
    for(const node of component)seen.add(node);
    components.push([...component]);
  }
  return components;
}

export function hasReturnPath(graph, { from, to }) {
  if (from === to || !graph.edges.some(edge => edge.from === from && edge.to === to)) return false;
  const visited = new Set([to]), pending = [to];
  for (const node of pending) {
    for (const edge of graph.edges) {
      if (edge.from !== node || visited.has(edge.to)) continue;
      if (edge.to === from) return true;
      visited.add(edge.to);
      pending.push(edge.to);
    }
  }
  return false;
}

export function validateGraph(graph) {
  const errors = [];
  const warnings = [];
  if (!graph || typeof graph !== 'object') return { ok: false, errors: ['graph must be an object'], warnings };
  if (typeof graph.id !== 'string' || !graph.id) errors.push('graph.id must be a non-empty string');
  if (graph.subgraphs != null && (typeof graph.subgraphs !== 'object' || Array.isArray(graph.subgraphs))) {
    return { ok: false, errors: [...errors, 'subgraphs must be an object'], warnings };
  }
  const seen = new Map();
  const nodeLevel = new Map();
  const claim = (id, where) => {
    if (seen.has(id)) errors.push(`duplicate id ${id} (${seen.get(id)} and ${where})`);
    seen.set(id, where);
  };
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    for (const kind of KINDS) {
      if (!Array.isArray(level[kind] ?? [])) { errors.push(`${key}.${kind} must be an array`); continue; }
      for (const item of level[kind] ?? []) {
        if (!item || typeof item.id !== 'string' || !item.id) { errors.push(`${key}.${kind}: item without id`); continue; }
        claim(item.id, `${key}.${kind}`);
        if (kind === 'nodes') nodeLevel.set(item.id, key);
      }
    }
    // Boxes in other layers (Flow) can own a floor too; a Flow box may also open the floor Calls has for its function.
    for (const layer of layersOf(level)) {
      const here = new Set((layer.nodes ?? []).map(n => n.id));
      for (const n of layer.nodes ?? []) {
        if (typeof n?.id !== 'string' || typeof n.label !== 'string' || !n.label.trim()) { errors.push(`${key} layer: box without id or label`); continue; }
        nodeLevel.set(n.id, key);
        if (n.child != null && !graph.subgraphs?.[n.child]) errors.push(`layer node ${n.id}: missing subgraph ${n.child}`);
      }
      for (const e of layer.edges ?? []) if (!here.has(e.from) || !here.has(e.to)) errors.push(`layer edge ${e.id}: unknown box in ${key}`);
      for (const g of layer.groups ?? []) if (!(g.members ?? []).every(m => here.has(m))) errors.push(`layer group ${g.id}: unknown member in ${key}`);
    }
  }
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    const here = new Set((level.nodes ?? []).map((n) => n.id));
    for (const n of level.nodes ?? []) {
      if (typeof n.label !== 'string' || !n.label.trim()) errors.push(`node ${n.id}: label must be a non-empty string`);
      for (const c of ['x', 'y']) if (n[c] != null && !Number.isFinite(n[c])) errors.push(`node ${n.id}: ${c} must be a number`);
      if (n.child != null) {
        if (n.child !== `sub:${n.id}`) errors.push(`node ${n.id}: child must be "sub:${n.id}"`);
        else if (!graph.subgraphs?.[n.child]) errors.push(`node ${n.id}: missing subgraph ${n.child}`);
      }
    }
    for (const e of level.edges ?? []) {
      if (!here.has(e.from)) errors.push(`edge ${e.id}: from "${e.from}" is not a node in ${key}`);
      if (!here.has(e.to)) errors.push(`edge ${e.id}: to "${e.to}" is not a node in ${key}`);
      if (e.from === e.to) errors.push(`edge ${e.id}: self-loop`);
    }
    for (const g of level.groups ?? []) {
      if (!Array.isArray(g.members)) { errors.push(`group ${g.id}: members must be an array`); continue; }
      for (const m of g.members) if (!here.has(m)) errors.push(`group ${g.id}: member "${m}" is not a node in ${key}`);
    }
  }
  for (const key of Object.keys(graph.subgraphs ?? {})) {
    const owner = key.startsWith('sub:') ? key.slice(4) : null;
    if (!owner || !nodeLevel.has(owner)) errors.push(`orphan subgraph ${key}`);
  }
  if (!Array.isArray(graph.notes ?? [])) {
    errors.push('notes must be an array');
  } else {
    for (const note of graph.notes ?? []) {
      claim(note.id, 'notes');
      if (typeof note.text !== 'string') errors.push(`note ${note.id}: text must be a string`);
      for (const [i, p] of (note.pointers ?? []).entries()) {
        if (!['node', 'edge', 'group'].includes(p.kind)) errors.push(`note ${note.id} pointer ${i}: bad kind "${p.kind}"`);
        else if (!findItem(graph, p.level, p.kind, p.target)) warnings.push(`note ${note.id} pointer ${i}: dangling target ${p.target}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function danglingPointers(graph) {
  const out = [];
  for (const note of graph.notes ?? []) {
    (note.pointers ?? []).forEach((p, index) => {
      if (!findItem(graph, p.level, p.kind, p.target)) out.push({ noteId: note.id, index });
    });
  }
  return out;
}

export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// id → { kind, level, item } across every level and the notes.
function flatten(graph) {
  const map = new Map();
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    for (const kind of KINDS) for (const item of level[kind] ?? []) map.set(item.id, { kind: kind.slice(0, -1), level: key, item });
  }
  for (const note of graph.notes ?? []) map.set(note.id, { kind: 'note', level: note.level ?? ROOT, item: note });
  return map;
}

const DIFF_IGNORED = new Set(['x', 'y', 'status']);
const comparable = (item) => stableStringify(Object.fromEntries(Object.entries(item).filter(([k]) => !DIFF_IGNORED.has(k))));

export function diffGraphs(a, b) {
  const fa = flatten(a);
  const fb = flatten(b);
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, e] of fb) {
    const old = fa.get(id);
    if (!old) added.push({ id, kind: e.kind, level: e.level });
    else if (comparable(old.item) !== comparable(e.item)) changed.push({ id, kind: e.kind, level: e.level });
  }
  for (const [id, e] of fa) if (!fb.has(id)) removed.push({ id, kind: e.kind, level: e.level });
  return { added, removed, changed };
}

const COL = 240;
const ROW = 110;
const PAD = 60;
const BAND_GAP = 30; // with ROW, leaves room for a group's label and padding between bands

export function layoutLevel(level) {
  const nodes = level.nodes ?? [];
  if (nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))) return level;
  const columnStep=Math.max(COL,...nodes.map(n=>(Number.isFinite(n.width)?n.width:160)+80));
  const rowStep=Math.max(ROW,...nodes.map(n=>(Number.isFinite(n.height)?n.height:56)+54));
  const incoming = new Map(nodes.map((n) => [n.id, []]));
  for (const e of level.edges ?? []) incoming.get(e.to)?.push(e.from);
  const depth = new Map();
  const visiting = new Set();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0; // cycle: stop climbing
    visiting.add(id);
    const parents = incoming.get(id).filter((p) => incoming.has(p));
    const d = parents.length ? Math.max(...parents.map(depthOf)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  const groups = (level.groups ?? []).filter((g) => g.members?.length);
  if (!groups.length) {
    const rows = new Map();
    const out = nodes.map((n) => {
      if (Number.isFinite(n.x) && Number.isFinite(n.y)) return n;
      const d = depthOf(n.id);
      const r = rows.get(d) ?? 0;
      rows.set(d, r + 1);
      return { ...n, x: PAD + d * columnStep, y: PAD + r * rowStep };
    });
    return { ...level, nodes: out };
  }
  // With groups: each group gets its own horizontal band so group boxes never overlap.
  // Ungrouped blocks share the first band; a block in several groups goes to the first.
  const missing = (n) => !(Number.isFinite(n.x) && Number.isFinite(n.y));
  const bandOf = new Map();
  groups.forEach((g, i) => { for (const m of g.members) if (!bandOf.has(m)) bandOf.set(m, i); });
  const bands = new Map();
  for (const n of nodes.filter(missing)) {
    const key = bandOf.has(n.id) ? `g${bandOf.get(n.id)}` : 'free';
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(n);
  }
  const minDepth = (list) => Math.min(...list.map((n) => depthOf(n.id)));
  const order = [...bands.keys()].sort((a, b) => (a === 'free' ? -1 : b === 'free' ? 1 : minDepth(bands.get(a)) - minDepth(bands.get(b))));
  const placed = nodes.filter((n) => !missing(n));
  let y = placed.length ? Math.max(...placed.map((n) => n.y)) + rowStep + BAND_GAP : PAD;
  const pos = new Map();
  for (const key of order) {
    const rows = new Map();
    let height = 0;
    for (const n of bands.get(key)) {
      const d = depthOf(n.id);
      const r = rows.get(d) ?? 0;
      rows.set(d, r + 1);
      height = Math.max(height, r + 1);
      pos.set(n.id, { x: PAD + d * columnStep, y: y + r * rowStep });
    }
    y += height * rowStep + BAND_GAP;
  }
  return { ...level, nodes: nodes.map((n) => (pos.has(n.id) ? { ...n, ...pos.get(n.id) } : n)) };
}

export function layoutGraph(graph) {
  const out = { ...layoutLevel(graph), subgraphs: {} };
  for (const [k, sub] of Object.entries(graph.subgraphs ?? {})) out.subgraphs[k] = layoutLevel(sub);
  return out;
}

// Three-way merge by id: the person's draft re-applied onto a newer version.
export function rebase(base, draft, theirs) {
  const fb = flatten(base);
  const fd = flatten(draft);
  const ft = flatten(theirs);
  const same = (x, y) => (x ? stableStringify(x.item) : null) === (y ? stableStringify(y.item) : null);
  const clashes = [];
  const picked = [];
  for (const id of new Set([...ft.keys(), ...fd.keys(), ...fb.keys()])) {
    const b = fb.get(id);
    const d = fd.get(id);
    const t = ft.get(id);
    let pick;
    if (same(b, d)) pick = t;
    else if (same(b, t)) pick = d;
    else if (same(d, t)) pick = t;
    else {
      pick = t;
      clashes.push({ id, reason: !t ? 'deleted on the new map' : !d ? 'you deleted it' : 'both changed' });
    }
    if (pick) picked.push(pick);
  }
  const blank = () => ({ nodes: [], edges: [], groups: [] });
  // A level keeps its own settings (a Logic-only floor stays one); its blocks, arrows and groups are merged below.
  const shell = level => { const { nodes, edges, groups, layers, ...rest } = level ?? {}; return { ...clone(rest), ...blank() }; };
  const out = { ...clone(theirs), ...blank(), notes: [], subgraphs: {} };
  for (const k of new Set([...Object.keys(theirs.subgraphs ?? {}), ...Object.keys(draft.subgraphs ?? {})])) out.subgraphs[k] = shell(theirs.subgraphs?.[k] ?? draft.subgraphs?.[k]);
  for (const { kind, level, item } of picked) {
    if (kind === 'note') { out.notes.push(clone(item)); continue; }
    const target = level === ROOT ? out : (out.subgraphs[level] ??= blank());
    target[`${kind}s`].push(clone(item));
  }
  // Layers DeNest draws (Logic, Flow), merged the same way, item by item: your sketch and notes on one side, the
  // new map's names or layout on the other.
  const layerOf = (g, level, name) => (level === ROOT ? g : g?.subgraphs?.[level])?.layers?.[name];
  for (const level of [ROOT, ...Object.keys(out.subgraphs)]) {
    const target = level === ROOT ? out : out.subgraphs[level];
    const names = new Set([theirs, draft].flatMap(g => Object.keys((level === ROOT ? g : g?.subgraphs?.[level])?.layers ?? {})));
    if (!names.size) { delete target.layers; continue; }
    target.layers = {};
    for (const name of names) {
      const b = layerOf(base, level, name), d = layerOf(draft, level, name), t = layerOf(theirs, level, name);
      const text = x => (x ? stableStringify(x) : null);
      let merged;
      if (text(b) === text(d)) merged = t;
      else if (text(b) === text(t)) merged = d;
      else if (!d || !t) merged = d ?? t;
      else {
        merged = { ...clone(t) };
        for (const kind of ['nodes', 'edges', 'groups']) {
          const ids = [...new Set([...(t[kind] ?? []), ...(d[kind] ?? [])].map(x => x.id))];
          const from = g => new Map((g?.[kind] ?? []).map(x => [x.id, x]));
          const mb = from(b), md = from(d), mt = from(t);
          merged[kind] = ids.flatMap(id => {
            const [x, y, z] = [mb.get(id), md.get(id), mt.get(id)].map(item => item ? stableStringify(item) : null);
            if (x === y) return mt.get(id) ? [clone(mt.get(id))] : [];
            if (x === z || y === z) return md.get(id) ? [clone(md.get(id))] : [];
            const bi = mb.get(id), di = md.get(id), ti = mt.get(id);
            if (!di || !ti) { clashes.push({ id, reason: !ti ? 'deleted on the new map' : 'you deleted it' }); return ti ? [clone(ti)] : []; }
            // Both sides changed the same block: keep their version, with the fields you changed on top
            // (a block you moved keeps its new place when its name arrives meanwhile).
            const out = clone(ti);
            for (const field of new Set([...Object.keys(di), ...Object.keys(bi ?? {})])) {
              const mine = stableStringify(di[field] ?? null), was = stableStringify(bi?.[field] ?? null), theirsNow = stableStringify(ti[field] ?? null);
              if (mine === was) continue;
              if (theirsNow !== was && theirsNow !== mine) clashes.push({ id, reason: 'both changed' });
              if (di[field] === undefined) delete out[field]; else out[field] = clone(di[field]);
            }
            return [out];
          });
        }
      }
      if (merged) target.layers[name] = clone(merged);
    }
    if (!Object.keys(target.layers).length) delete target.layers;
  }
  // An inner level stays while some block opens it, in Calls or in a layer.
  const opened = new Set([out, ...Object.values(out.subgraphs)].flatMap((lv) => [...lv.nodes, ...Object.values(lv.layers ?? {}).flatMap(layer => layer?.nodes ?? [])].map((n) => n.child).filter(Boolean)));
  for (const k of Object.keys(out.subgraphs)) if (!opened.has(k)) delete out.subgraphs[k];
  for (const lv of [out, ...Object.values(out.subgraphs)]) {
    const here = new Set(lv.nodes.map((n) => n.id));
    lv.edges = lv.edges.filter((e) => {
      const ok = here.has(e.from) && here.has(e.to);
      if (!ok && !clashes.some((c) => c.id === e.id)) clashes.push({ id: e.id, reason: 'its block was deleted' });
      return ok;
    });
    lv.groups = lv.groups.map((g) => ({ ...g, members: g.members.filter((m) => here.has(m)) }));
  }
  return { graph: out, clashes };
}

// What the agent needs from a Send in one document: labelled changes, open notes with their targets, and files.
// Everything the person has sketched in the Logic layer and DeNest has not redrawn yet: blocks and arrows they added
// (with the data each takes and gives, and the blocks at the other end), DeNest blocks and arrows marked to remove,
// and renames. All of it goes with every Send, so a sketch is never lost if one Send fails or is not built yet; it
// leaves the map when the code changes and DeNest maps it again.
function logicSketch(base, next, files) {
  const out = { added: [], connected: [], removed: [], renamed: [], kinds: [] };
  for (const level of levelKeys(next)) {
    const logic = getLevel(next, level)?.layers?.logic;
    if (!logic) continue;
    const node = id => logic.nodes.find(n => n.id === id);
    const name = id => node(id)?.label ?? id;
    const note = id => { const ref = node(id)?.ref; if (ref) files.add(ref); };
    for (const n of logic.nodes) {
      if (n.by === 'user') {
        const takes = logic.edges.filter(e => e.to === n.id && !e.removed).map(e => { note(e.from); return { data: e.label || null, from: name(e.from), fromId: e.from }; });
        const gives = logic.edges.filter(e => e.from === n.id && !e.removed).map(e => { note(e.to); return { data: e.label || null, to: name(e.to), toId: e.to }; });
        out.added.push({ id: n.id, level, label: n.label, desc: n.desc || null, takes, gives });
      }
      if (n.removed) { note(n.id); out.removed.push({ id: n.id, level, kind: 'block', label: n.label, ref: n.ref ?? null }); }
      if (n.by !== 'user' && n.renamedFrom && n.renamedFrom !== n.label) { note(n.id); out.renamed.push({ id: n.id, level, from: n.renamedFrom, to: n.label, ref: n.ref ?? null }); }
    }
    for (const e of logic.edges) {
      // An arrow into or out of a sketched block is told with that block; this is one between two existing blocks.
      if (e.by === 'user' && node(e.from)?.by !== 'user' && node(e.to)?.by !== 'user') {
        note(e.from); note(e.to);
        out.connected.push({ id: e.id, level, data: e.label || null, from: name(e.from), fromId: e.from, to: name(e.to), toId: e.to });
      }
      if (e.removed) { note(e.from); note(e.to); out.removed.push({ id: e.id, level, kind: 'arrow', label: `${name(e.from)} → ${name(e.to)}${e.label ? ` (${e.label})` : ''}`, fromId: e.from, toId: e.to }); }
    }
    // A group's kind is how its steps run (repeat, either/or, together, may fail): changing it asks for code.
    for (const g of logic.groups ?? []) {
      if (g.removed) continue;
      const members = g.members.map(id => { note(id); return { id, label: name(id) }; });
      if (g.by !== 'user' && g.kindFrom && g.kindFrom !== g.kind) out.kinds.push({ id: g.id, level, label: g.label, from: g.kindFrom, to: g.kind, members, desc: g.desc || null });
      if (g.by === 'user' && !['plain', 'user'].includes(g.kind)) out.kinds.push({ id: g.id, level, label: g.label, to: g.kind, members, made: true, desc: g.desc || null });
    }
  }
  return Object.values(out).some(list => list.length) ? out : null;
}

// Changes that only touch the map (names, descriptions, looks, folding, frames, where blocks sit, notes): DeNest keeps
// them on new maps by itself, so the agent has nothing to do for them. Compared with the version the developer started
// from, so only what changed since is listed.
function logicLooks(base, next) {
  const out = [];
  for (const level of levelKeys(next)) {
    const logic = getLevel(next, level)?.layers?.logic, was = base ? getLevel(base, level)?.layers?.logic : null;
    if (!logic) continue;
    const old = (list, id) => (was?.[list] ?? []).find(x => x.id === id);
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    for (const n of logic.nodes) {
      if (n.by === 'user') continue;
      const o = old('nodes', n.id), what = [];
      if (n.renamedFrom && n.label !== o?.label) what.push(`renamed to "${n.label}"`);
      if (n.descEdited && n.desc !== o?.desc) what.push('description written');
      if (!same(n.style, o?.style)) what.push(n.style ? 'look changed' : 'look reset');
      if (n.moved && (n.x !== o?.x || n.y !== o?.y)) what.push('moved');
      if ((n.blockNotes?.length ?? 0) !== (o?.blockNotes?.length ?? 0)) what.push('notes changed');
      if (what.length) out.push({ level, id: n.id, kind: 'block', label: n.label, what });
    }
    for (const e of logic.edges) {
      if (e.by === 'user') continue;
      const o = old('edges', e.id);
      if (!same(e.style, o?.style)) out.push({ level, id: e.id, kind: 'arrow', label: e.label || 'arrow', what: [e.style ? 'look changed' : 'look reset'] });
    }
    for (const g of logic.groups ?? []) {
      const o = old('groups', g.id), what = [];
      if (g.by === 'user' && !o && ['plain', 'user'].includes(g.kind)) what.push('group made');
      if (g.removed && !o?.removed) what.push('ungrouped');
      if (!g.removed && o?.removed) what.push('grouped again');
      if (!!g.folded !== !!o?.folded) what.push(g.folded ? 'folded' : 'unfolded');
      if (g.renamedFrom && g.label !== o?.label) what.push(`renamed to "${g.label}"`);
      if (g.descEdited && g.desc !== o?.desc) what.push('description written');
      if (!same(g.style, o?.style)) what.push(g.style ? 'look changed' : 'look reset');
      if ((g.blockNotes?.length ?? 0) !== (o?.blockNotes?.length ?? 0)) what.push('notes changed');
      if (what.length) out.push({ level, id: g.id, kind: 'group', label: g.label, what });
    }
  }
  // Flow frames: renamed, described, restyled or taken away.
  for (const level of levelKeys(next)) {
    const flow = getLevel(next, level)?.layers?.flow, was = base ? getLevel(base, level)?.layers?.flow : null;
    for (const g of flow?.groups ?? []) {
      const o = (was?.groups ?? []).find(x => x.id === g.id), what = [];
      if (g.removed && !o?.removed) what.push('ungrouped');
      if (g.renamedFrom && g.label !== o?.label) what.push(`renamed to "${g.label}"`);
      if (g.descEdited && g.desc !== o?.desc) what.push('description written');
      if (JSON.stringify(g.style ?? null) !== JSON.stringify(o?.style ?? null)) what.push(g.style ? 'look changed' : 'look reset');
      if (what.length) out.push({ level, id: g.id, kind: 'group', layer: 'flow', label: g.label, what });
    }
  }
  for (const note of next.notes ?? []) {
    if (note.layer !== 'logic') continue;
    const o = (base?.notes ?? []).find(x => x.id === note.id);
    if (!o || o.text !== note.text) out.push({ level: note.level ?? ROOT, id: note.id, kind: 'note', label: String(note.text).slice(0, 60), what: [o ? 'note edited' : 'note added'] });
  }
  return out;
}

export function buildBrief(base, next) {
  const raw = base ? diffGraphs(base, next) : { added: [], removed: [], changed: [] };
  const blocksOnly = (list) => list.filter((x) => x.kind !== 'note'); // notes are listed on their own below
  const d = { added: blocksOnly(raw.added), removed: blocksOnly(raw.removed), changed: blocksOnly(raw.changed) };
  const itemOf = (g, x) => (x.kind === 'note' ? g.notes?.find((n) => n.id === x.id) : findItem(g, x.level, x.kind, x.id));
  const labelOf = (it) => it?.label || it?.text?.slice(0, 60) || (it?.from ? `${it.from}→${it.to}` : null);
  const describe = (g) => (x) => ({ ...x, label: labelOf(itemOf(g, x)) ?? x.id });
  const files = new Set();
  for (const x of [...d.added, ...d.changed]) { const ref = itemOf(next, x)?.ref; if (ref) files.add(ref); }
  const notes = (next.notes ?? []).filter((n) => n.status !== 'resolved').map((n) => ({
    id: n.id,
    text: n.text,
    targets: (n.pointers ?? []).map((p) => {
      const it = findItem(next, p.level, p.kind, p.target);
      if (it?.ref) files.add(it.ref);
      return { kind: p.kind, id: p.target, level: p.level ?? ROOT, label: labelOf(it), ref: it?.ref ?? null, missing: !it };
    }),
  }));
  const blockNotes = levelKeys(next).flatMap(level => [...(getLevel(next,level).nodes ?? []), ...(getLevel(next,level).layers?.logic?.nodes ?? [])].flatMap(node => (node.blockNotes ?? []).filter(n=>n.status!=='resolved').map(note=>{
    if(node.ref) files.add(node.ref);
    return {id:note.id,text:note.text,nodeId:node.id,level,label:node.label,ref:node.ref ?? null};
  })));
  const sketch = logicSketch(base, next, files), looks = logicLooks(base, next);
  return { added: d.added.map(describe(next)), removed: d.removed.map(describe(base)), changed: d.changed.map(describe(next)), notes, blockNotes,
    ...(sketch ? { sketch } : {}), ...(looks.length ? { looks } : {}), files: [...files] };
}

// Whether a Send asks for code: blocks, arrows or kinds changed, or a note added or edited. The rest (names, looks,
// places, folding) only touches the map and is kept by itself.
const noteTexts = graph => new Set([...(graph?.notes ?? []).filter(note => note.id !== 'denest-gaps').map(note => [note.id, note.text]),
  ...[graph, ...Object.values(graph?.subgraphs ?? {})].flatMap(level => [...(level?.nodes ?? []), ...layersOf(level).flatMap(layer => [...(layer.nodes ?? []), ...(layer.groups ?? [])])])
    .flatMap(item => (item.blockNotes ?? []).map(note => [note.id, note.text]))].map(item => JSON.stringify(item)));
export function newNoteIds(before, graph) {
  const known = noteTexts(before);
  return new Set([...noteTexts(graph)].filter(item => !known.has(item)).map(item => JSON.parse(item)[0]));
}
export function asksForCode(before, graph, brief = buildBrief(before, graph)) {
  const { added, removed, changed, sketch } = brief ?? {};
  return [added, removed, changed, sketch?.added, sketch?.connected, sketch?.removed, sketch?.kinds].some(list => list?.length) || newNoteIds(before, graph).size > 0;
}
