import { ROOT, clone, getLevel, allIds, nextId, levelOfNode, layoutGraph, layoutLevel, stableStringify } from './graph.js';

export const NODE_W = 160;
export const NODE_H = 56;
export const NOTE_W = 200;
export const nodeWidth = n => Number.isFinite(n.width) ? Math.max(100, n.width) : NODE_W;
export const nodeHeight = n => Number.isFinite(n.height) ? Math.max(48, n.height) : NODE_H;
export const noteWidth = n => Number.isFinite(n.width) ? Math.max(120, n.width) : NOTE_W;
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 3;
const MAX_HISTORY = 200;

export function wrapText(text, max = 26) {
  const lines = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if (line && `${line} ${word}`.length > max) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    lines.push(line);
  }
  return lines.slice(0, 12);
}

export const noteHeight = (note) => Math.max(Number.isFinite(note.height) ? note.height : 0, 28 + wrapText(note.text, Math.max(12, Math.floor((noteWidth(note)-20)/7))).length * 18);

export function normalizeGraph(graph) {
  const g = clone(graph ?? {});
  g.id ??= 'draft';
  const fixLevel = (lv) => {
    lv.nodes ??= [];
    lv.edges ??= [];
    lv.groups ??= [];
    return lv;
  };
  fixLevel(g);
  g.subgraphs ??= {};
  for (const k of Object.keys(g.subgraphs)) g.subgraphs[k] = fixLevel(g.subgraphs[k] ?? {});
  g.notes = (g.notes ?? []).map((p) => ({
    status: 'open', level: ROOT, x: 0, y: 0, ...p,
    pointers: (p.pointers ?? []).map((q) => ({ level: ROOT, ...q })),
  }));
  return layoutGraph(g);
}

// Ignore version envelopes, but include manual arrangement and nested edits.
// Default sizes and empty note collections compare as their rendered equivalents.
export function hasGraphChanges(graph, base) {
  if(!base)return false;
  const content=g=>{
    const level=lv=>({...lv,nodes:lv.nodes.map(n=>({...n,width:nodeWidth(n),height:nodeHeight(n),blockNotes:n.blockNotes??[]}))});
    const n=normalizeGraph(g);
    // The top level's layers (Logic sketches, notes on Logic blocks) count as board changes too.
    return {nodes:level(n).nodes,edges:n.edges,groups:n.groups,layers:n.layers??null,
      subgraphs:Object.fromEntries(Object.entries(n.subgraphs).map(([k,v])=>[k,level(v)])),
      notes:n.notes.map(p=>({...p,width:noteWidth(p),height:noteHeight(p)}))};
  };
  return stableStringify(content(graph))!==stableStringify(content(base));
}

class ModelError extends Error {}

// A block of any layer on a level: Calls first, then the layers DeNest draws.
// A block, or a group in a layer (Logic, Flow): notes can sit on either.
export const GROUP_KINDS = ['loop', 'branch', 'path', 'together', 'try', 'plain'];
function anyNodeIn(lv, id) {
  const n = (lv.nodes ?? []).find((x) => x.id === id) ?? Object.values(lv.layers ?? {}).flatMap((layer) => [...(layer?.nodes ?? []), ...(layer?.groups ?? [])]).find((x) => x.id === id);
  if (!n) throw new ModelError(`unknown block ${id}`);
  return n;
}
function layerIn(lv, name) {
  // The first block drawn in Logic on an empty level makes its Logic layer.
  if (name === 'logic' && !lv.layers?.logic && !(lv.nodes ?? []).length) lv.layers = { ...(lv.layers ?? {}), logic: { nodes: [], edges: [], groups: [], laidOut: true } };
  const layer = lv.layers?.[name];
  if (!layer) throw new ModelError('This level has no such layer');
  layer.nodes ??= []; layer.edges ??= []; layer.groups ??= [];
  return layer;
}
function layerItem(layer, kind, id) {
  const item = layer[kind].find((x) => x.id === id);
  if (!item) throw new ModelError(`unknown item ${id}`);
  return item;
}
function levelFor(g, state, cmd) {
  const key = cmd.level ?? state.view.level;
  const lv = getLevel(g, key);
  if (!lv) throw new ModelError(`unknown level ${key}`);
  return [key, lv];
}

function nodeIn(lv, id) {
  const n = lv.nodes.find((x) => x.id === id);
  if (!n) throw new ModelError(`no node ${id} here`);
  return n;
}

function itemIn(lv, kind, id) {
  const item = lv[`${kind}s`].find((x) => x.id === id);
  if (!item) throw new ModelError(`no ${kind} ${id} here`);
  return item;
}

function noteById(g, id) {
  const p = g.notes.find((x) => x.id === id);
  if (!p) throw new ModelError(`no note ${id}`);
  return p;
}

function deleteSubtree(g, node) {
  if (!node.child) return;
  const sub = g.subgraphs[node.child];
  delete g.subgraphs[node.child];
  for (const n of sub?.nodes ?? []) deleteSubtree(g, n);
}

const noLoopOrDup = (lv, edge, self) => {
  if (edge.from === edge.to) throw new ModelError('cannot connect a block to itself');
  if (lv.edges.some((x) => x !== self && x.from === edge.from && x.to === edge.to)) throw new ModelError('connection already exists');
};

// Each edit mutates a draft copy of the graph; throwing ModelError cancels it.
const EDITS = {
  resizeItem(g, cmd, state) {
    const [,lv] = levelFor(g,state,cmd);
    const item = lv.nodes.find(n=>n.id===cmd.id) || g.notes.find(n=>n.id===cmd.id&&n.level===state.view.level);
    if(!item) throw new ModelError('Only blocks and notes can be resized');
    const isNote=g.notes.includes(item), minWidth=isNote?120:100;
    if(!Number.isFinite(cmd.width)||!Number.isFinite(cmd.height)||cmd.width<minWidth||cmd.height<48||cmd.width>2000||cmd.height>2000) throw new ModelError('Size is outside the supported range');
    item.width=Math.round(cmd.width);item.height=Math.round(cmd.height);
  },
  addNode(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const id = nextId('n', allIds(g));
    lv.nodes.push({ id, label: cmd.label ?? 'New step', kind: cmd.kind ?? 'step', desc: '', x: cmd.x ?? 0, y: cmd.y ?? 0 });
    return { id, select: [id] };
  },
  updateNode(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const n = nodeIn(lv, cmd.id);
    const { id, child, ...patch } = cmd.patch;
    if (patch.label != null && !String(patch.label).trim()) throw new ModelError('label cannot be empty');
    Object.assign(n, patch);
  },
  // Sketching in Logic: the person's own blocks and arrows (by: 'user'), DeNest's marked "to remove" rather than
  // deleted, so Send can ask the agent for exactly that change. The agent changes the code; DeNest redraws the map.
  addLayerNode(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer);
    const id = nextId('n', allIds(g)), label = String(cmd.label ?? '').trim().slice(0, 60) || 'New step';
    layer.nodes.push({ id, label, kind: 'step', by: 'user', desc: '', x: Math.round(cmd.x ?? 0), y: Math.round(cmd.y ?? 0), w: 210, h: 60, ins: [], outs: [], moved: true });
    return { id, select: [id] };
  },
  updateLayerNode(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), n = layerItem(layerIn(lv, cmd.layer), 'nodes', cmd.id);
    const { label, desc } = cmd.patch ?? {};
    if (label != null) {
      const text = String(label).trim().slice(0, 60);
      if (!text) throw new ModelError('label cannot be empty');
      if (n.by !== 'user' && text !== n.label && n.renamedFrom == null) n.renamedFrom = n.label;
      if (n.renamedFrom === text) delete n.renamedFrom;
      n.label = text;
      delete n.namedBy;
      n.engine = { ...(n.engine ?? {}), named: true };
    }
    if (desc != null) { n.desc = String(desc).slice(0, 2000); n.descEdited = true; }
  },
  addLayerEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer);
    const a = layerItem(layer, 'nodes', cmd.from), b = layerItem(layer, 'nodes', cmd.to);
    if (a.id === b.id) throw new ModelError('cannot connect a block to itself');
    if (layer.edges.some(e => e.from === a.id && e.to === b.id && !e.removed)) throw new ModelError('connection already exists');
    const label = String(cmd.label ?? '').trim().slice(0, 60), id = nextId('e', allIds(g));
    layer.edges.push({ id, from: a.id, to: b.id, kind: 'data', by: 'user', names: label ? [label] : [], label });
    a.outs = [...(a.outs ?? []), label]; b.ins = [...(b.ins ?? []), label];
    // Their other arrows are drawn again around the new one; the blocks themselves stay where DeNest put them.
    a.rewired = true; b.rewired = true;
    return { id, select: [id] };
  },
  updateLayerEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer), e = layerItem(layer, 'edges', cmd.id);
    if (e.by !== 'user') throw new ModelError('Only arrows you drew can be renamed');
    const label = String(cmd.patch?.label ?? '').trim().slice(0, 60), old = e.label;
    e.label = label; e.names = label ? [label] : [];
    const swap = (list = []) => { const i = list.indexOf(old); return i < 0 ? [...list, label] : list.map((x, j) => j === i ? label : x); };
    const a = layer.nodes.find(n => n.id === e.from), b = layer.nodes.find(n => n.id === e.to);
    if (a) a.outs = swap(a.outs); if (b) b.ins = swap(b.ins);
  },
  deleteLayerItems(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer), ids = new Set(cmd.ids ?? []);
    const gone = new Set(layer.nodes.filter(n => ids.has(n.id) && n.by === 'user').map(n => n.id));
    for (const n of layer.nodes) if (ids.has(n.id) && n.by !== 'user') n.removed = true;
    const dropEdge = e => gone.has(e.from) || gone.has(e.to) || (ids.has(e.id) && e.by === 'user');
    for (const e of layer.edges) if (ids.has(e.id) && e.by !== 'user') e.removed = true;
    for (const e of layer.edges.filter(dropEdge)) {
      const a = layer.nodes.find(n => n.id === e.from), b = layer.nodes.find(n => n.id === e.to);
      if (a) a.outs = (a.outs ?? []).filter((x, i, list) => x !== e.label || list.indexOf(x) !== i);
      if (b) b.ins = (b.ins ?? []).filter((x, i, list) => x !== e.label || list.indexOf(x) !== i);
    }
    layer.edges = layer.edges.filter(e => !dropEdge(e));
    for (const n of layer.nodes.filter(n => gone.has(n.id))) if (n.child) delete g.subgraphs[n.child];
    layer.nodes = layer.nodes.filter(n => !gone.has(n.id));
    for (const gr of layer.groups) if (ids.has(gr.id) && gr.by !== 'user') gr.removed = true;
    layer.groups = layer.groups.filter(gr => !(ids.has(gr.id) && gr.by === 'user')).map(gr => ({ ...gr, members: gr.members.filter(m => !gone.has(m)) })).filter(gr => gr.members.length);
    g.notes = g.notes.filter(p => !ids.has(p.id));
    return { select: [...ids].filter(id => layer.nodes.some(n => n.id === id && n.removed) || layer.edges.some(e => e.id === id && e.removed) || layer.groups.some(gr => gr.id === id && gr.removed)) };
  },
  restoreLayerItems(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer), ids = new Set(cmd.ids ?? []);
    for (const item of [...layer.nodes, ...layer.edges, ...layer.groups]) if (ids.has(item.id)) delete item.removed;
  },
  addLayerGroup(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), layer = layerIn(lv, cmd.layer);
    const members = [...new Set(cmd.members ?? [])].filter(id => layer.nodes.some(n => n.id === id));
    if (!members.length) throw new ModelError('Select blocks to group');
    const kind = cmd.kind ?? 'plain';
    if (!GROUP_KINDS.includes(kind)) throw new ModelError('Group kinds are ' + GROUP_KINDS.join(', '));
    const id = nextId('g', allIds(g));
    layer.groups.push({ id, kind, by: 'user', label: String(cmd.label ?? 'Group').trim().slice(0, 60) || 'Group', members });
    return { id, select: [id] };
  },
  // Any group, DeNest's or yours: its kind, name, description, look and whether it is folded. A change to one of
  // DeNest's keeps what it was, so Send can tell the agent what you changed.
  updateLayerGroup(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd), gr = layerItem(layerIn(lv, cmd.layer), 'groups', cmd.id);
    const { label, desc, kind, style, folded } = cmd.patch ?? {};
    if (label != null) {
      const text = String(label).trim().slice(0, 60);
      if (!text) throw new ModelError('label cannot be empty');
      if (gr.by !== 'user' && text !== gr.label && gr.renamedFrom == null) gr.renamedFrom = gr.label;
      if (gr.renamedFrom === text) delete gr.renamedFrom;
      gr.label = text;
      delete gr.namedBy;
    }
    if (desc != null) { gr.desc = String(desc).slice(0, 2000); gr.descEdited = true; }
    if (kind != null) {
      if (!GROUP_KINDS.includes(kind)) throw new ModelError('Group kinds are ' + GROUP_KINDS.join(', '));
      const was = gr.kind === 'user' ? 'plain' : gr.kind;
      if (gr.by !== 'user' && kind !== was && gr.kindFrom == null) gr.kindFrom = was;
      if (gr.kindFrom === kind) delete gr.kindFrom;
      gr.kind = kind;
    }
    if (style !== undefined) {
      const color = value => value == null || value === '' ? undefined : /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : (() => { throw new ModelError('Colors are #rrggbb'); })();
      const look = { bg: color(style?.bg), border: color(style?.border) };
      for (const k of Object.keys(look)) if (look[k] === undefined) delete look[k];
      if (Object.keys(look).length) gr.style = look; else delete gr.style;
    }
    if (folded != null) { if (folded) gr.folded = true; else { delete gr.folded; makeRoom(layerIn(lv, cmd.layer), gr); } }
  },
  // Where blocks sit in a layer DeNest draws (Logic). Their arrows are drawn again around them by the canvas, and
  // their frames measured again, so only positions change.
  moveLayerNodes(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const layer = lv.layers?.[cmd.layer];
    if (!layer) throw new ModelError('This level has no such layer');
    if (!Number.isFinite(cmd.dx) || !Number.isFinite(cmd.dy) || Math.abs(cmd.dx) > 20000 || Math.abs(cmd.dy) > 20000) throw new ModelError('Move is outside the supported range');
    const ids = new Set(cmd.ids ?? []);
    const nodes = layer.nodes.filter(n => ids.has(n.id));
    if (!nodes.length) throw new ModelError('Block not found in this layer');
    for (const n of nodes) { n.x = Math.round((n.x ?? 0) + cmd.dx); n.y = Math.round((n.y ?? 0) + cmd.dy); n.moved = true; }
  },
  // The look of an arrow in a layer DeNest draws (Logic): its color and line.
  styleLayerEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const e = lv.layers?.[cmd.layer]?.edges?.find(x => x.id === cmd.id);
    if (!e) throw new ModelError('Arrow not found in this layer');
    const color = cmd.style?.color;
    if (color != null && color !== '' && !/^#[0-9a-f]{6}$/i.test(color)) throw new ModelError('Colors are #rrggbb');
    const line = cmd.style?.line;
    if (line != null && line !== '' && !['solid', 'dashed', 'dotted'].includes(line)) throw new ModelError('Lines are solid, dashed or dotted');
    const style = { ...(color ? { color: color.toLowerCase() } : {}), ...(line ? { line } : {}) };
    if (Object.keys(style).length) e.style = style; else delete e.style;
  },
  // The look of a block in a layer DeNest draws (Logic): its shape and colors. The map itself stays the engine's.
  styleLayerNode(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const n = lv.layers?.[cmd.layer]?.nodes?.find(x => x.id === cmd.id);
    if (!n) throw new ModelError('Block not found in this layer');
    const color = value => value == null || value === '' ? undefined : /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : (() => { throw new ModelError('Colors are #rrggbb'); })();
    const style = { shape: cmd.style?.shape && cmd.style.shape !== 'box' ? (() => { throw new ModelError('Only the box shape exists for now'); })() : undefined,
      bg: color(cmd.style?.bg), fg: color(cmd.style?.fg) };
    for (const k of Object.keys(style)) if (style[k] === undefined) delete style[k];
    if (Object.keys(style).length) n.style = style; else delete n.style;
  },
  moveItems(g, cmd, state) {
    const [key, lv] = levelFor(g, state, cmd);
    const ids = new Set(cmd.ids);
    for (const n of lv.nodes) if (ids.has(n.id)) { n.x += cmd.dx; n.y += cmd.dy; }
    for (const p of g.notes) if (ids.has(p.id) && p.level === key) { p.x += cmd.dx; p.y += cmd.dy; }
  },
  deleteItems(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const ids = new Set(cmd.ids);
    const removed = lv.nodes.filter((n) => ids.has(n.id));
    for (const n of removed) deleteSubtree(g, n);
    const gone = new Set(removed.map((n) => n.id));
    lv.nodes = lv.nodes.filter((n) => !gone.has(n.id));
    lv.edges = lv.edges.filter((e) => !ids.has(e.id) && !gone.has(e.from) && !gone.has(e.to));
    lv.groups = lv.groups.filter((gr) => !ids.has(gr.id)).map((gr) => ({ ...gr, members: gr.members.filter((m) => !gone.has(m)) }));
    g.notes = g.notes.filter((p) => !ids.has(p.id));
    return { select: [] };
  },
  duplicateNodes(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const taken = allIds(g);
    const select = [];
    for (const id of cmd.ids) {
      const src = nodeIn(lv, id);
      const copy = { ...clone(src), id: nextId('n', taken), x: src.x + 30, y: src.y + 30 };
      delete copy.child;
      taken.add(copy.id);
      lv.nodes.push(copy);
      select.push(copy.id);
    }
    return { select };
  },
  addEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    nodeIn(lv, cmd.from);
    nodeIn(lv, cmd.to);
    noLoopOrDup(lv, cmd, null);
    const id = nextId('e', allIds(g));
    lv.edges.push({ id, from: cmd.from, to: cmd.to, label: cmd.label ?? '' });
    return { id, select: [id] };
  },
  updateEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    itemIn(lv, 'edge', cmd.id).label = String(cmd.patch.label ?? '');
  },
  rerouteEdge(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const e = itemIn(lv, 'edge', cmd.id);
    nodeIn(lv, cmd.target);
    const next = { ...e, [cmd.end]: cmd.target };
    noLoopOrDup(lv, next, e);
    Object.assign(e, next);
  },
  addGroup(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    if (!cmd.members?.length) throw new ModelError('a group needs at least one block');
    for (const m of cmd.members) nodeIn(lv, m);
    const id = nextId('g', allIds(g));
    lv.groups.push({ id, label: cmd.label ?? 'Group', members: [...cmd.members] });
    return { id, select: [id] };
  },
  ungroup(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const ids = new Set(cmd.ids ?? []);
    lv.groups = lv.groups.filter(group => !ids.has(group.id) && !group.members.some(id => ids.has(id)));
    return { select: [...ids].filter(id => lv.nodes.some(node => node.id === id)) };
  },
  updateGroup(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    const label = String(cmd.patch.label ?? '');
    if (!label.trim()) throw new ModelError('label cannot be empty');
    itemIn(lv, 'group', cmd.id).label = label;
  },
  addBlockNote(g, cmd, state) {
    const [key, lv] = levelFor(g, state, cmd);
    const node = anyNodeIn(lv, cmd.nodeId);
    const text = String(cmd.text ?? '').trim();
    if (!text) throw new ModelError('note cannot be empty');
    node.blockNotes ??= [];
    const id = nextId('bn', new Set(node.blockNotes.map(n=>n.id)));
    node.blockNotes.push({id,text,status:'open'});
    return {id,select:[node.id]};
  },
  updateBlockNote(g, cmd, state) {
    const [,lv]=levelFor(g,state,cmd);
    const note=anyNodeIn(lv,cmd.nodeId).blockNotes?.find(n=>n.id===cmd.id);
    if(!note) throw new ModelError('block note not found');
    note.text=String(cmd.text ?? '');
  },
  deleteBlockNote(g, cmd, state) {
    const [,lv]=levelFor(g,state,cmd);
    const node=anyNodeIn(lv,cmd.nodeId);
    node.blockNotes=(node.blockNotes ?? []).filter(n=>n.id!==cmd.id);
  },
  addNote(g, cmd, state) {
    const id = nextId('p', allIds(g));
    g.notes.push({ id, text: cmd.text ?? '', x: cmd.x ?? 0, y: cmd.y ?? 0, level: cmd.level ?? state.view.level, status: 'open', pointers: [], ...(cmd.layer === 'logic' ? { layer: 'logic' } : {}) });
    return { id, select: [id] };
  },
  updateNote(g, cmd) {
    const p = noteById(g, cmd.id);
    if (cmd.patch.text != null) { p.text = String(cmd.patch.text); delete p.brief; }
    if (cmd.patch.status != null) {
      if (!['open', 'resolved'].includes(cmd.patch.status)) throw new ModelError('bad status');
      p.status = cmd.patch.status;
    }
  },
  addPointer(g, cmd, state) {
    const p = noteById(g, cmd.noteId);
    const [key, lv] = levelFor(g, state, cmd);
    if (!['node', 'edge', 'group'].includes(cmd.kind)) throw new ModelError(`bad pointer kind ${cmd.kind}`);
    itemIn(lv, cmd.kind, cmd.target);
    if (p.pointers.some((x) => x.kind === cmd.kind && x.target === cmd.target && x.level === key)) throw new ModelError('note already points there');
    p.pointers.push({ kind: cmd.kind, target: cmd.target, level: key });
  },
  removePointer(g, cmd) {
    const p = noteById(g, cmd.noteId);
    if (!p.pointers[cmd.index]) throw new ModelError('no such pointer');
    p.pointers.splice(cmd.index, 1);
  },
  relayout(g, cmd, state) {
    const [, lv] = levelFor(g, state, cmd);
    lv.nodes = layoutLevel({ ...lv, nodes: lv.nodes.map(({ x, y, ...n }) => n) }).nodes;
  },
  ensureSubgraph(g, cmd) {
    const key = levelOfNode(g, cmd.nodeId);
    if (!key) throw new ModelError(`no node ${cmd.nodeId}`);
    const lv = getLevel(g, key), n = lv.nodes.find((x) => x.id === cmd.nodeId) ?? lv.layers?.logic?.nodes.find((x) => x.id === cmd.nodeId);
    const inLogic = !lv.nodes.some((x) => x.id === cmd.nodeId);
    n.child = `sub:${n.id}`;
    g.subgraphs[n.child] ??= { nodes: [], edges: [], groups: [], ...(inLogic ? { logicOnly: true, layers: { logic: { nodes: [], edges: [], groups: [], laidOut: true } } } : {}) };
  },
};

const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

// A section that was closed opens to its full size: what stands in its way moves aside.
function makeRoom(layer, gr) {
  if (!gr.w) return;
  const closed = layer.groups.filter(g => g !== gr && g.folded && !g.removed && g.w && !g.members.some(id => gr.members.includes(id)));
  const units = [...closed.map(g => ({ x: g.x, y: g.y + (g.h - 64) / 2, w: 230, h: 64, items: [g, ...layer.nodes.filter(n => g.members.includes(n.id))] })),
    ...layer.nodes.filter(n => !n.side && !gr.members.includes(n.id) && !closed.some(g => g.members.includes(n.id))).map(n => ({ x: n.x, y: n.y, w: n.w ?? 210, h: n.h ?? 60, items: [n] }))];
  // Its own steps keep their arrows; the others, and the frames around them, are drawn again.
  if (layer.bundles) for (const n of layer.nodes) if (!gr.members.includes(n.id)) n.rewired = true;
  if (!units.some(u => u.x < gr.x + gr.w && gr.x < u.x + u.w && u.y < gr.y + gr.h && gr.y < u.y + u.h)) return;
  const middle = gr.y + gr.h / 2, dx = Math.max(0, gr.w - 230), dy = Math.max(0, (gr.h - 64) / 2);
  for (const u of units) {
    // The other row moves up or down as a whole.
    const row = layer.wrapped && (u.y >= layer.wrapped.y) - (middle >= layer.wrapped.y);
    if (row) { for (const item of u.items) item.y += row * dy; continue; }
    const right = u.x >= gr.x + 230 ? dx : 0, down = right || u.x + u.w <= gr.x ? 0 : u.y + u.h / 2 > middle ? dy : -dy;
    for (const item of u.items) { item.x += right; item.y += down; }
  }
  if (layer.wrapped && middle < layer.wrapped.y) layer.wrapped.y += dy;
  for (const n of layer.nodes) if (!gr.members.includes(n.id)) n.rewired = true;
}

export function createModel(graph) {
  let state = { graph: normalizeGraph(graph), view: { level: ROOT, zoom: 1, panX: 0, panY: 0 }, selection: [], dirty: false };
  let past = [];
  let future = [];
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(state));
  const keepLevel = () => {
    if (!getLevel(state.graph, state.view.level)) state = { ...state, view: { ...state.view, level: ROOT } };
  };
  const swapGraph = (graph, extra) => {
    state = { ...state, graph, selection: [], ...extra };
    keepLevel();
    emit();
  };

  const model = {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispatch(cmd) {
      const edit = EDITS[cmd.type];
      if (!edit) throw new Error(`unknown command ${cmd.type}`);
      const g = clone(state.graph);
      let result;
      try {
        result = edit(g, cmd, state) ?? {};
      } catch (err) {
        if (err instanceof ModelError) return { error: err.message };
        throw err;
      }
      past.push(state.graph);
      if (past.length > MAX_HISTORY) past.shift();
      future = [];
      const ids = allIds(g);
      state = { ...state, graph: g, dirty: true, selection: result.select ?? state.selection.filter((id) => ids.has(id)) };
      keepLevel();
      emit();
      return result;
    },
    undo() {
      if (!past.length) return false;
      future.push(state.graph);
      swapGraph(past.pop(), { dirty: true });
      return true;
    },
    redo() {
      if (!future.length) return false;
      past.push(state.graph);
      swapGraph(future.pop(), { dirty: true });
      return true;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    select(ids) {
      state = { ...state, selection: [...ids] };
      emit();
    },
    enterLevel(key) {
      if (!getLevel(state.graph, key)) return false;
      state = { ...state, view: { ...state.view, level: key }, selection: [] };
      emit();
      return true;
    },
    setViewport({ zoom = state.view.zoom, panX = state.view.panX, panY = state.view.panY }) {
      state = { ...state, view: { ...state.view, zoom: clampZoom(zoom), panX, panY } };
      emit();
    },
    zoomAt(sx, sy, factor) {
      const { zoom, panX, panY } = state.view;
      const z = clampZoom(zoom * factor);
      model.setViewport({ zoom: z, panX: sx - ((sx - panX) * z) / zoom, panY: sy - ((sy - panY) * z) / zoom });
    },
    fitView(width, height) {
      const key = state.view.level;
      const lv = getLevel(state.graph, key);
      const boxes = [
        ...lv.nodes.map((n) => [n.x, n.y, nodeWidth(n), nodeHeight(n)]),
        ...state.graph.notes.filter((p) => p.level === key).map((p) => [p.x, p.y, noteWidth(p), noteHeight(p)]),
      ];
      if (!boxes.length) return model.setViewport({ zoom: 1, panX: 0, panY: 0 });
      const minX = Math.min(...boxes.map((b) => b[0]));
      const minY = Math.min(...boxes.map((b) => b[1]));
      const maxX = Math.max(...boxes.map((b) => b[0] + b[2]));
      const maxY = Math.max(...boxes.map((b) => b[1] + b[3]));
      const pad = 40;
      const zoom = clampZoom(Math.min(1, (width - 2 * pad) / (maxX - minX), (height - 2 * pad) / (maxY - minY)));
      model.setViewport({ zoom, panX: (width - (maxX - minX) * zoom) / 2 - minX * zoom, panY: (height - (maxY - minY) * zoom) / 2 - minY * zoom });
    },
    load(graph, { dirty = false } = {}) {
      past = [];
      future = [];
      swapGraph(normalizeGraph(graph), { dirty });
    },
    markClean() {
      state = { ...state, dirty: false };
      emit();
    },
  };
  return model;
}
