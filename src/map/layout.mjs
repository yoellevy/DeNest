// DeNest engine, server side only: places the Logic layer of every level once, when a map is saved, so the browser
// only draws. Layered left to right, each block's data in on the left and out on the right, right-angle arrows,
// loop and "runs together" frames kept around their blocks. Block sizes are fixed, so naming never moves anything.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let elk = null;
const engine = () => elk ??= new (require('elkjs/lib/elk.bundled.js'))();

const round = value => Math.round(value * 10) / 10;
export const blockSize = node => ['input', 'portal', 'result', 'error'].includes(node.kind) ? { w: 180, h: 44 } : { w: 210, h: 60 };

export async function layoutLevel(layer) {
  const groups = [...(layer.groups ?? [])].sort((a, b) => a.members.length - b.members.length);
  // Each frame sits in the smallest frame holding all its blocks; each block in the smallest frame holding it.
  const parentGroup = g => groups.find(o => o !== g && g.members.every(m => o.members.includes(m)) && (o.members.length > g.members.length || groups.indexOf(o) > groups.indexOf(g)));
  const containers = new Map([[null, { id: 'root', children: [] }]]);
  for (const g of groups) containers.set(g, { id: 'frame:' + g.id, children: [], layoutOptions: { 'elk.padding': '[top=36,left=22,bottom=22,right=22]' } });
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
