// DeNest engine, server side only: places the Logic layer of every level once, when a map is saved, so the browser
// only draws. Layered left to right, each block's data in on the left and out on the right, right-angle arrows,
// loop and "runs together" frames kept around their blocks. Block sizes are fixed, so naming never moves anything.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let elk = null;
const engine = () => elk ??= new (require('elkjs/lib/elk.bundled.js'))();

const round = value => Math.round(value * 10) / 10;
export const blockSize = node => node.kind === 'folded' ? { w: 230, h: 64 } : ['input', 'portal', 'result', 'error'].includes(node.kind) ? { w: 180, h: 44 } : node.brief ? { w: 250, h: 84 } : { w: 210, h: 60 };

export async function layoutLevel(layer) {
  const groups = [...(layer.groups ?? [])].sort((a, b) => a.members.length - b.members.length);
  // Each frame sits in the smallest frame holding all its blocks; each block in the smallest frame holding it.
  const parentGroup = g => groups.find(o => o !== g && g.members.every(m => o.members.includes(m)) && (o.members.length > g.members.length || groups.indexOf(o) > groups.indexOf(g)));
  const containers = new Map([[null, { id: 'root', children: [] }]]);
  for (const g of groups) containers.set(g, { id: 'frame:' + g.id, children: [], layoutOptions: { 'elk.padding': '[top=36,left=22,bottom=22,right=22]', 'elk.layered.spacing.nodeNodeBetweenLayers': '98' } });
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
    'elk.layered.spacing.nodeNodeBetweenLayers': '98', 'elk.spacing.nodeNode': '34', 'elk.layered.spacing.edgeNodeBetweenLayers': '22',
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

// A long, flat level continues on a second row, so its text stays readable when all of it is in view. It is cut in a
// clear gap between two columns; arrows over the cut run down and back to the left between the rows. A loop or path
// that is cut holds both rows. Nothing is done when no cut makes the level easier to read.
const view = { w: 1100, h: 700 };
const zoomOf = boxes => Math.min(1, view.w / (Math.max(...boxes.map(b => b.x + b.w)) - Math.min(...boxes.map(b => b.x))), view.h / (Math.max(...boxes.map(b => b.y + b.h)) - Math.min(...boxes.map(b => b.y))));
export function wrapLevel(layer) {
  delete layer.wrapped;
  const closed = layer.groups.filter(g => g.folded && !g.removed && g.w).filter((g, _, all) => !all.some(o => o !== g && o.members.length > g.members.length && g.members.every(id => o.members.includes(id))));
  const foldOf = new Map(closed.flatMap(g => g.members.map(id => [id, g])));
  const units = [...layer.nodes.filter(n => !foldOf.has(n.id)).map(n => ({ x: n.x, y: n.y, w: n.w, h: n.h, ids: [n.id], items: [n] })),
    ...closed.map(g => ({ x: g.x, y: g.y + (g.h - 64) / 2, w: 230, h: 64, ids: g.members, items: [...layer.nodes.filter(n => g.members.includes(n.id)), ...layer.groups.filter(o => o.members.every(id => g.members.includes(id)))] }))];
  const frames = layer.groups.filter(g => g.w && !g.members.every(id => foldOf.has(id))).sort((a, b) => a.members.length - b.members.length);
  const rect = g => ({ x: g.x, y: g.y - 14, w: g.w, h: g.h + 14 }), bottom = list => Math.max(...list.map(b => b.y + b.h)), top = list => Math.min(...list.map(b => b.y));
  if (units.length < 4) return layer;
  const before = zoomOf([...units, ...frames.map(rect)]);
  // Arrows between the steps behind a closed section move with it.
  const behind = e => foldOf.has(e.from) && foldOf.get(e.from) === foldOf.get(e.to);
  const lines = [...layer.edges.filter(e => e.points?.length && !behind(e)).map(e => ({ get: () => e.points, set: points => { e.points = points; } })),
    ...Object.keys(layer.bundles?.points ?? {}).filter(key => layer.bundles.points[key]?.length).map(key => ({ get: () => layer.bundles.points[key], set: points => { layer.bundles.points[key] = points; } }))];
  let best = null;
  for (const unit of units) {
    const from = unit.x + unit.w, next = Math.min(...units.filter(u => u.x >= from).map(u => u.x));
    if (!Number.isFinite(next) || next - from < 50 || units.some(u => u.x < next && u.x + u.w > from)) continue;
    const first = units.filter(u => u.x < next), second = units.filter(u => u.x >= next), ids = new Set(first.flatMap(u => u.ids));
    const cut = frames.filter(g => g.members.some(id => ids.has(id)) && !g.members.every(id => ids.has(id)));
    const whole = frames.filter(g => !cut.includes(g)), whole1 = whole.filter(g => ids.has(g.members[0])), whole2 = whole.filter(g => !ids.has(g.members[0]));
    const crossing = lines.filter(line => { const xs = line.get().map(p => p[0]); return Math.min(...xs) < from + 16 && Math.max(...xs) > from + 16; });
    const step = Math.min(9, (next - from - 34) / Math.max(1, crossing.length)), gap = 64 + crossing.length * 10;
    const left = cut.length ? Math.max(...cut.map(g => g.x)) : Math.min(...units.map(u => u.x)) - 20;
    const dx = left + 14 - (from + 16), row1 = bottom([...first, ...whole1.map(rect)]), dy = row1 + gap - top([...second, ...whole2.map(rect)]);
    const moved = second.map(u => ({ ...u, x: u.x + dx, y: u.y + dy })), boxes = new Map(whole.map(g => [g, whole2.includes(g) ? { x: g.x + dx, y: g.y + dy, w: g.w, h: g.h } : { x: g.x, y: g.y, w: g.w, h: g.h }]));
    for (const g of cut) {
      const held = [...[...first, ...moved].filter(u => u.ids.some(id => g.members.includes(id))), ...frames.filter(o => o !== g && boxes.has(o) && o.members.every(id => g.members.includes(id))).map(o => boxes.get(o))];
      const x = Math.min(g.x, ...held.map(b => b.x - 22)), y = top(held) - 36;
      boxes.set(g, { x, y, w: Math.max(...held.map(b => b.x + b.w)) + 22 - x, h: bottom(held) + 22 - y });
    }
    // A frame must not take in a block that is not its own.
    if (cut.some(g => { const b = boxes.get(g); return [...first, ...moved].some(u => !u.ids.some(id => g.members.includes(id)) && u.x < b.x + b.w && b.x < u.x + u.w && u.y < b.y + b.h && b.y < u.y + u.h); })) continue;
    const zoom = zoomOf([...first, ...moved, ...[...boxes.values()].map(b => ({ ...b, y: b.y - 14, h: b.h + 14 }))]);
    if (zoom > before * 1.15 && zoom > (best?.zoom ?? 0)) best = { zoom, second, boxes, crossing, step, dx, dy, at: from + 16, row1 };
  }
  if (!best) return layer;
  const { second, boxes, crossing, step, dx, dy, at, row1 } = best, shift = ([x, y]) => [round(x + dx), round(y + dy)], over = new Map(crossing.map((line, i) => [line, i]));
  for (const line of lines) {
    const points = line.get(), i = over.get(line);
    if (i === undefined) { if (points[0][0] > at) line.set(points.map(shift)); continue; }
    const passes = points.slice(1).map((p, k) => [points[k], p, k]).filter(([a, b]) => (a[0] <= at) !== (b[0] <= at));
    // Only a plain arrow to the right is led to the next row; the canvas draws the others itself.
    if (passes.length !== 1 || passes[0][0][0] > at) { line.set([]); continue; }
    const [[, y], , k] = passes[0], x = at + i * step, lane = row1 + 28 + i * 10;
    line.set([...points.slice(0, k + 1), [round(x), y], [round(x), round(lane)], [round(x + dx), round(lane)], shift([x, y]), ...points.slice(k + 1).map(shift)]);
  }
  const later = new Set(second.flatMap(u => u.ids));
  for (const e of layer.edges) if (e.points?.length && behind(e) && later.has(e.from)) e.points = e.points.map(shift);
  for (const unit of second) for (const item of unit.items) { item.x = round(item.x + dx); item.y = round(item.y + dy); }
  for (const [g, b] of boxes) Object.assign(g, { x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) });
  layer.wrapped = { y: round(row1 + 14) };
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
  for (const key of ['bundles', 'wrapped']) if (main[key]) layer[key] = main[key]; else delete layer[key];
  return layer;
}

// A level with sections: closed ones take the room of one block, and their steps keep their own layout behind it.
export async function layoutSections(layer) {
  for (const g of layer.groups) for (const key of ['x', 'y', 'w', 'h']) delete g[key];
  for (const n of layer.nodes) { delete n.moved; delete n.rewired; }
  delete layer.bundles;
  await layoutLevel(layer);
  const closed = layer.groups.filter(g => g.by === 'agent' && g.folded && !g.removed);
  if (!closed.length) return wrapLevel(layer);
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
  return wrapLevel(layer);
}

// Every Logic layer of a map that is not placed yet.
export async function layoutLogic(graph) {
  const levels = [graph, ...Object.values(graph.subgraphs ?? {})];
  for (const level of levels) {
    const logic = level.layers?.logic;
    if (!logic || logic.laidOut) continue;
    try { wrapLevel(await layoutLevel(logic)); } catch (error) { logic.layoutError = String(error.message ?? error).slice(0, 120); }
  }
  return graph;
}
