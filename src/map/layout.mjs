// DeNest engine, server side only: places the Logic layer of every level once, when a map is saved, so the browser
// only draws. Layered left to right, each block's data in on the left and out on the right, right-angle arrows,
// loop and "runs together" frames kept around their blocks. Block sizes are fixed, so naming never moves anything.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let elk = null;
const engine = () => elk ??= new (require('elkjs/lib/elk.bundled.js'))();

const round = value => Math.round(value * 10) / 10;
export const blockSize = node => node.kind === 'folded' ? { w: 230, h: 64 } : ['input', 'portal', 'result', 'error'].includes(node.kind) ? { w: 180, h: 44 } : { w: 210, h: 60 };

export async function layoutLevel(layer) {
  const groups = [...(layer.groups ?? [])].sort((a, b) => a.members.length - b.members.length);
  // Each frame sits in the smallest frame holding all its blocks; each block in the smallest frame holding it.
  const parentGroup = g => groups.find(o => o !== g && g.members.every(m => o.members.includes(m)) && (o.members.length > g.members.length || groups.indexOf(o) > groups.indexOf(g)));
  const containers = new Map([[null, { id: 'root', children: [] }]]);
  for (const g of groups) containers.set(g, { id: 'frame:' + g.id, children: [], layoutOptions: { 'elk.padding': '[top=36,left=22,bottom=22,right=22]', 'elk.layered.spacing.nodeNodeBetweenLayers': '70' } });
  for (const g of groups) containers.get(parentGroup(g) ?? null).children.push(containers.get(g));
  const portIndex = (list, label) => Math.max(0, (list ?? []).indexOf(label));
  for (const n of layer.nodes) {
    const { w, h } = blockSize(n);
    containers.get(groups.find(g => g.members.includes(n.id)) ?? null).children.push({
      id: n.id, width: w, height: h, layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER' },
      ports: [...(n.ins ?? []).map((_, i) => ({ id: `${n.id}|in|${i}`, width: 1, height: 1, layoutOptions: { 'elk.port.side': 'WEST', 'elk.port.index': String(i) } })),
        ...(n.outs ?? []).map((_, i) => ({ id: `${n.id}|out|${i}`, width: 1, height: 1, layoutOptions: { 'elk.port.side': 'EAST', 'elk.port.index': String(i) } }))],
    });
  }
  const byId = new Map(layer.nodes.map(n => [n.id, n]));
  const root = containers.get(null);
  root.layoutOptions = {
    'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '34', 'elk.layered.spacing.edgeNodeBetweenLayers': '22',
    'elk.spacing.edgeEdge': '14', 'elk.layered.mergeEdges': 'true', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  };
  root.edges = layer.edges.map(e => ({ id: e.id,
    sources: [`${e.from}|out|${portIndex(byId.get(e.from)?.outs, e.label)}`], targets: [`${e.to}|in|${portIndex(byId.get(e.to)?.ins, e.label)}`] }));
  // A block with no ports (an end with nothing named) still needs its arrows to land.
  for (const n of layer.nodes) for (const c of containers.values()) for (const child of c.children) if (child.id === n.id && !child.ports.length) delete child.layoutOptions;
  for (const e of root.edges) {
    const [from] = e.sources[0].split('|'), [to] = e.targets[0].split('|');
    if (!(byId.get(from)?.outs ?? []).length) e.sources = [from];
    if (!(byId.get(to)?.ins ?? []).length) e.targets = [to];
  }
  const out = await engine().layout(root);
  // Shapes come back relative to their frame; an arrow's points relative to the frame ELK names as its container.
  const offset = { root: { x: 0, y: 0 } };
  const place = (item, ox, oy) => {
    for (const c of item.children ?? []) {
      const x = ox + c.x, y = oy + c.y;
      if (c.children) {
        offset[c.id] = { x, y };
        const g = groups.find(q => 'frame:' + q.id === c.id);
        Object.assign(g, { x: round(x), y: round(y), w: round(c.width), h: round(c.height) });
        place(c, x, y);
      } else Object.assign(byId.get(c.id), { x: round(x), y: round(y), w: c.width, h: c.height });
    }
  };
  place(out, 0, 0);
  const edges = new Map(layer.edges.map(e => [e.id, e]));
  const collect = item => {
    for (const e of item.edges ?? []) {
      const o = offset[e.container ?? item.id] ?? { x: 0, y: 0 };
      const points = (e.sections ?? []).flatMap(s => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]).map(p => [round(p.x + o.x), round(p.y + o.y)]);
      if (edges.has(e.id)) edges.get(e.id).points = points;
    }
    for (const c of item.children ?? []) if (c.children) collect(c);
  };
  collect(out);
  layer.laidOut = true;
  return layer;
}

// A level as the agent arranged it. Side details (settings, progress, logging) take no room in the flow: they stand in
// a row beneath it, and the canvas shows them when asked.
export async function arrangeLevel(layer) {
  const side = new Set(layer.nodes.filter(n => n.side).map(n => n.id)), edges = layer.edges.filter(e => !side.has(e.from) && !side.has(e.to));
  if (!side.size) return layoutSections(layer);
  const ports = (id, end) => [...new Set(edges.filter(e => e[end] === id).map(e => e.label))];
  const main = { edges, nodes: layer.nodes.filter(n => !side.has(n.id)).map(n => ({ ...n, ins: ports(n.id, 'to'), outs: ports(n.id, 'from') })),
    groups: layer.groups.map(g => ({ ...g, members: g.members.filter(id => !side.has(id)) })).filter(g => g.members.length) };
  await layoutSections(main);
  const placed = new Map([...main.nodes, ...main.groups].map(item => [item.id, item]));
  for (const item of [...layer.nodes, ...layer.groups]) { for (const key of ['x', 'y', 'w', 'h', 'moved', 'rewired']) delete item[key]; const at = placed.get(item.id); if (at) Object.assign(item, { x: at.x, y: at.y, w: at.w, h: at.h }); }
  const left = Math.min(...main.nodes.map(n => n.x)), bottom = Math.max(...main.nodes.map(n => n.y + n.h), ...main.groups.map(g => g.y + g.h));
  layer.nodes.filter(n => n.side).forEach((n, i) => Object.assign(n, { ...blockSize(n), x: left + (i % 5) * 250, y: round(bottom + 80 + Math.floor(i / 5) * 90) }));
  for (const e of layer.edges) if (side.has(e.from) || side.has(e.to)) e.points = [];
  layer.laidOut = true;
  if (main.bundles) layer.bundles = main.bundles; else delete layer.bundles;
  return layer;
}

// A level with sections: closed ones take the room of one block, and their steps keep their own layout behind it.
export async function layoutSections(layer) {
  for (const g of layer.groups) for (const key of ['x', 'y', 'w', 'h']) delete g[key];
  for (const n of layer.nodes) { delete n.moved; delete n.rewired; }
  delete layer.bundles;
  await layoutLevel(layer);
  const closed = layer.groups.filter(g => g.by === 'agent' && g.folded && !g.removed);
  if (!closed.length) return layer;
  const foldOf = new Map(closed.flatMap(g => g.members.map(id => [id, g]))), at = id => foldOf.get(id)?.id ?? id, edges = new Map();
  // All arrows between a closed section and the same block run as one.
  const bundled = e => foldOf.has(e.from) || foldOf.has(e.to), bundleOf = e => `${at(e.from)}>${at(e.to)}`;
  for (const e of layer.edges) if (at(e.from) !== at(e.to)) edges.set(bundled(e) ? bundleOf(e) : e.id, { ...e, ...(bundled(e) ? { id: bundleOf(e), label: bundleOf(e) } : {}), from: at(e.from), to: at(e.to) });
  const ports = (id, end, name) => [...new Set([...edges.values()].filter(e => e[end] === id).map(e => e[name]))];
  const inside = g => closed.some(c => c === g || g.members.every(id => c.members.includes(id)));
  const small = { nodes: [...layer.nodes.filter(n => !foldOf.has(n.id)).map(n => ({ ...n, ins: ports(n.id, 'to', 'label'), outs: ports(n.id, 'from', 'label') })), ...closed.map(g => ({ id: g.id, kind: 'folded', ins: ports(g.id, 'to', 'label'), outs: ports(g.id, 'from', 'label') }))],
    groups: layer.groups.filter(g => !inside(g)).map(g => ({ ...g, members: [...new Set(g.members.map(at))] })), edges: [...edges.values()] };
  await layoutLevel(small);
  const placed = new Map([...small.nodes, ...small.groups, ...small.edges].map(item => [item.id, item]));
  for (const c of closed) {
    const { x, y } = placed.get(c.id), dx = x - c.x, dy = y - (c.h - 64) / 2 - c.y;
    for (const item of [...layer.nodes.filter(n => foldOf.get(n.id) === c), ...layer.groups.filter(g => g.members.every(id => c.members.includes(id)))]) { item.x = round(item.x + dx); item.y = round(item.y + dy); }
    for (const e of layer.edges) if (foldOf.get(e.from) === c && foldOf.get(e.to) === c) e.points = e.points?.map(([px, py]) => [round(px + dx), round(py + dy)]);
  }
  for (const n of layer.nodes) if (!foldOf.has(n.id)) { const p = placed.get(n.id); n.x = p.x; n.y = p.y; }
  for (const g of layer.groups) if (!inside(g)) { const { x, y, w, h } = placed.get(g.id); Object.assign(g, { x, y, w, h }); }
  for (const e of layer.edges) if (at(e.from) !== at(e.to)) e.points = bundled(e) ? [] : placed.get(e.id)?.points;
  layer.bundles = { closed: closed.map(g => g.id).sort(), points: Object.fromEntries(small.edges.filter(e => e.id.includes('>')).map(e => [e.id, e.points])) };
  return layer;
}

// Every Logic layer of a map that is not placed yet.
export async function layoutLogic(graph) {
  const levels = [graph, ...Object.values(graph.subgraphs ?? {})];
  for (const level of levels) {
    const logic = level.layers?.logic;
    if (!logic || logic.laidOut) continue;
    try { await layoutLevel(logic); } catch (error) { logic.layoutError = String(error.message ?? error).slice(0, 120); }
  }
  return graph;
}
