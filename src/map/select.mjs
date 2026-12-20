// DeNest engine, server side only: chooses what a map shows and folds it into levels of a few boxes each.
// Every box that hides detail is a black box the canvas opens with Map Inside.
import { posix } from 'node:path';
import { flowFloor } from './flow.mjs';
import { logicFloor } from './logic.mjs';

export const maxBoxes = 12;
const isTest = path => /(^|\/)(tests?|__tests__|fixtures|spec)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
const stopWords = new Set('the and for with from into how what when where which that this map flow show does work works through its are was were has have will would can new our your about over then them they only also just like'.split(' '));
export const words = text => (text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []).filter(word => word.length >= 3 && !stopWords.has(word));

export function defaultLabel(unit) {
  if (!unit) return 'Step';
  if (unit.kind === 'route') return unit.name.replace(/^route /, '').slice(0, 60);
  if (unit.kind === 'tool') return ('Tool ' + unit.handoff).slice(0, 60);
  if (unit.kind === 'module') return unit.name.slice(0, 60);
  const parts = unit.qname.split('.').filter(part => !part.startsWith('route ') && !part.startsWith('tool '));
  return (parts.slice(-2).join('.') || unit.name).slice(0, 60);
}
const describe = unit => `${unit.kind === 'route' ? 'Route' : unit.kind === 'tool' ? 'Agent tool handler' : unit.kind === 'module' ? 'Module code' : unit.kind === 'method' ? 'Method' : 'Function'} in ${unit.path}`;

// Units that many others call and that call little themselves, such as fail() or prefix(), are folded into their callers.
export function helpers(graph) {
  const result = new Set();
  for (const [id, list] of graph.incoming) {
    const out = graph.edges.get(id)?.length ?? 0;
    // Short only: a long function many places call (a sampler's loop) is a real step, not a helper.
    const short = (graph.units.get(id)?.end ?? 0) - (graph.units.get(id)?.start ?? 0) <= 15;
    if (list.length >= 6 && out <= 1 && short) result.add(id);
    // Tiny functions that call nothing, such as a URL builder or a predicate, are detail, not steps.
    const unit = graph.units.get(id);
    if (unit && !unit.entry && (unit.kind === 'function' || unit.kind === 'method') && out === 0 && unit.end - unit.start <= 3) result.add(id);
  }
  return result;
}

const genericWords = new Set('forward run main call init get process execute start handle apply model step pipeline inference sample'.split(' '));
// Words written like code (SanaPipeline, vae_decode, mapCode), and the methods that run a class.
const codeName = token => /[_$]|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(token);
const mainMethods = ['forward', '__call__', 'run', 'call', 'main', 'execute', 'start', 'handle', 'generate'];
// The function a request names outright: path:line, or Class.method, the first one mentioned. Other names in the
// request describe the flow; they do not move its start.
function namedEntry(graph, intent) {
  const units = [...graph.units.values()].filter(unit => unit.kind !== 'class' && unit.kind !== 'module');
  for (const [, path, line] of intent.matchAll(/([\w.-]+(?:[\/\\][\w.-]+)*\.\w+):(\d+)/g)) {
    const clean = path.replaceAll('\\', '/').toLowerCase();
    const at = units.filter(unit => { const own = unit.path.toLowerCase(); return (own === clean || own.endsWith('/' + clean) || clean.endsWith('/' + own)) && unit.start <= Number(line) && unit.end >= Number(line); })
      .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    if (at) return [at];
  }
  for (const [token] of intent.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g)) {
    const name = token.toLowerCase(), found = units.filter(unit => unit.qname.toLowerCase() === name || unit.qname.toLowerCase().endsWith('.' + name));
    if (found.length) return found;
  }
  // A class named without a method: the method the request also names, else the one that runs the class. Only when the
  // request names no function itself.
  const tokens = (intent.match(/[A-Za-z_$][\w$]*/g) ?? []), code = tokens.filter(codeName);
  if (code.some(token => units.some(unit => unit.name === token))) return null;
  for (const token of code) {
    const methods = units.filter(unit => unit.qname.split('.').at(-2) === token);
    for (const name of [...tokens, ...mainMethods]) { const found = methods.filter(unit => unit.name === name); if (found.length) return found; }
  }
  return null;
}

export function chooseEntry(graph, intent) {
  const named = namedEntry(graph, intent);
  // Only words written like code (SanaPipeline.forward, vae_decode, mapCode) name a function exactly; a plain word
  // such as "inference" is a topic, not a name.
  const tokens = new Set((intent.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) ?? [])
    .filter(token => /[._$]|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(token)).map(token => token.toLowerCase()));
  const paths = (intent.match(/[\w.-]+\/[\w./-]+/g) ?? []).map(path => path.toLowerCase());
  const wanted = new Set(words(intent));
  const scored = [];
  for (const unit of graph.units.values()) {
    if (unit.kind === 'class') continue;
    let score = named?.includes(unit) ? 1000 : 0, exact = score > 0;
    const name = unit.name.toLowerCase(), qname = unit.qname.toLowerCase();
    // A file name in the request points at the file (below), not at its module code as a named function.
    if (unit.kind !== 'module' && (tokens.has(name) || tokens.has(qname) || tokens.has(qname.split('.').slice(-2).join('.')))) { score += 10; exact = true; }
    if (unit.handoff && (intent.includes(unit.handoff) || tokens.has(unit.handoff.toLowerCase()))) { score += 10; exact = true; }
    if (paths.some(path => unit.path.toLowerCase().endsWith(path))) score += 4;
    const ownList = words(unit.qname + ' ' + (unit.handoff ?? ''));
    // ControlNet is split into control + net; someone may write controlnet.
    const own = new Set([...ownList, ...ownList.slice(1).map((word, i) => ownList[i] + word).filter(word => wanted.has(word))]);
    for (const word of own) if (wanted.has(word)) score += 2;
    // A name that adds specifics nobody asked for (ControlNet, Inpaint) is a variant, not the flow itself.
    score -= Math.min(3, [...own].filter(word => !wanted.has(word) && !genericWords.has(word)).length);
    for (const word of words(posix.basename(unit.path))) if (wanted.has(word)) score += 0.5;
    const out = graph.edges.get(unit.id)?.length ?? 0;
    score += Math.min(3, out / 4) + (unit.entry ? 1 : 0) - (isTest(unit.path) ? 8 : 0);
    if (score > 0) scored.push({ unit, score, exact, out });
  }
  scored.sort((a, b) => b.score - a.score || b.out - a.out);
  // A request that describes a flow in words ("prompt -> encoder -> denoising -> decode") is matched by what each
  // candidate's flow reaches, not only by its own name: the start whose flow covers the most of what was asked wins.
  // A start named exactly in the request keeps its place.
  if (!scored[0]?.exact && wanted.size >= 3) {
    for (const candidate of scored.slice(0, 40)) {
      const reached = new Set([candidate.unit.id]), queue = [candidate.unit.id], seen = new Set();
      while (queue.length && reached.size < 400) for (const edge of graph.edges.get(queue.shift()) ?? []) if (!reached.has(edge.to)) { reached.add(edge.to); queue.push(edge.to); }
      for (const id of reached) { const unit = graph.units.get(id); for (const word of words(unit.qname + ' ' + posix.basename(unit.path))) if (wanted.has(word)) seen.add(word); }
      candidate.score += seen.size * 3 + Math.min(8, Math.log2(reached.size));
    }
    scored.sort((a, b) => b.score - a.score || b.out - a.out);
  }
  // The other likely starts travel with the answer, so a vague request can be re-aimed in one step.
  if (scored[0]) { const seen = new Set([scored[0].unit.qname]); scored[0].unit.alternatives = scored.slice(1).filter(item => !seen.has(item.unit.qname) && seen.add(item.unit.qname)).slice(0, 4).map(item => item.unit); }
  return scored[0]?.unit ?? null;
}

// A breadth-first tree from the entry, in call-site order, skipping helpers. Each unit is shown once.
function flowTree(graph, root, { maxUnits = 160 } = {}) {
  const skip = helpers(graph), parent = new Map([[root, null]]), children = new Map([[root, []]]), uses = new Map(), order = [root], via = new Map();
  for (let i = 0; i < order.length && order.length < maxUnits; i++) {
    const id = order[i];
    const list = [...(graph.edges.get(id) ?? [])].sort((a, b) => Number(a.ref.split(':').at(-1)) - Number(b.ref.split(':').at(-1)));
    for (const edge of list) {
      if (skip.has(edge.to) && edge.to !== root) { if (!uses.has(id)) uses.set(id, new Set()); uses.get(id).add(edge.to); continue; }
      if (parent.has(edge.to) || isTest(graph.units.get(edge.to)?.path ?? '')) continue;
      parent.set(edge.to, id); via.set(edge.to, edge); children.set(edge.to, []); children.get(id).push(edge.to); order.push(edge.to);
      if (order.length >= maxUnits) break;
    }
  }
  return { parent, children, uses, order, via };
}

export class LevelBuilder {
  constructor(graph, { startNode = 0, startEdge = 0 } = {}) { this.graph = graph; this.node = startNode; this.edge = startEdge; this.group = 0; this.boxes = []; }
  nodeId() { return 'n' + ++this.node; }
  edgeId() { return 'e' + ++this.edge; }
  groupId() { return 'g' + this.node + '_' + ++this.group; }
}

function subtreeOf(tree, id, into = new Set()) {
  into.add(id);
  for (const child of tree.children.get(id) ?? []) subtreeOf(tree, child, into);
  return into;
}

// Edges between visible boxes: any connection from one box's units to another's, labelled by its first call site.
function connect(builder, level, covered) {
  const owner = new Map();
  for (const [nodeId, units] of covered) for (const unit of units) if (!owner.has(unit)) owner.set(unit, nodeId);
  const seen = new Set();
  for (const [nodeId, units] of covered) for (const unit of units) for (const edge of builder.graph.edges.get(unit) ?? []) {
    const target = owner.get(edge.to);
    if (!target || target === nodeId || seen.has(nodeId + '>' + target) || level.edges.length >= 60) continue;
    seen.add(nodeId + '>' + target);
    const callee = builder.graph.units.get(edge.to);
    level.edges.push({ id: builder.edgeId(), from: nodeId, to: target, label: (edge.label ?? 'calls ' + (callee?.name ?? '')).slice(0, 80), ref: edge.ref,
      confidence: edge.confidence, ...(edge.rule ? { rule: edge.rule } : {}) });
  }
}


// One level of a flow: the most important steps under `root`, up to the box limit. Steps that lead to more code,
// cross into another file or hand work to another part of the system (HTTP, agent tools, queues) are shown first.
// Whatever stays hidden under a step becomes that step's own level, opened with Map Inside.
function flowLevel(builder, tree, root, depth, graph, subgraphs, hidden = null, wanted = new Set()) {
  const inScope = id => !hidden || hidden.has(id);
  const size = new Map();
  const measure = id => { let total = 1; for (const child of tree.children.get(id) ?? []) if (inScope(child)) total += measure(child); size.set(id, total); return total; };
  measure(root);
  const visible = [root], chosen = new Set([root]);
  const priority = id => {
    const edge = tree.via.get(id), parent = graph.units.get(tree.parent.get(id)), unit = graph.units.get(id);
    let depthFromRoot = 0;
    for (let cursor = id; cursor && cursor !== root; cursor = tree.parent.get(cursor)) depthFromRoot++;
    const relevant = words(unit?.qname ?? '').filter(word => wanted.has(word)).length;
    return Math.log2(size.get(id) ?? 1) * 2 + (edge?.rule && edge.rule !== 'name' ? 4 : 0) + (parent && unit && parent.path !== unit.path ? 1 : 0) +
      (edge?.confidence === 'proven' ? 0.5 : 0) + relevant * 3 - depthFromRoot * 0.8;
  };
  const candidates = [...(tree.children.get(root) ?? [])].filter(inScope);
  while (visible.length < maxBoxes && candidates.length) {
    let best = 0;
    for (let i = 1; i < candidates.length; i++) if (priority(candidates[i]) > priority(candidates[best])) best = i;
    const [id] = candidates.splice(best, 1);
    visible.push(id); chosen.add(id);
    for (const child of tree.children.get(id) ?? []) if (inScope(child)) candidates.push(child);
  }
  const level = { nodes: [], edges: [], groups: [] }, nodeOf = new Map();
  for (const id of visible) {
    const unit = graph.units.get(id), node = unitNode(builder, unit, id === root ? { kind: 'source' } : {});
    // Hidden detail under this step: its descendants that are not shown here and not under another shown step.
    const inner = new Set([id]);
    const collect = current => { for (const child of tree.children.get(current) ?? []) if (inScope(child) && !chosen.has(child)) { inner.add(child); collect(child); } };
    collect(id);
    if (inner.size > 1 && id !== root) {
      if (depth > 0) { node.child = 'sub:' + node.id; subgraphs['sub:' + node.id] = flowLevel(builder, tree, id, depth - 1, graph, subgraphs, inner, wanted); }
      else node.engine.expandable = true;
    } else if (inner.size > 1 && id === root && visible.length === 1) node.engine.expandable = true;
    if (id !== root && inner.size === 1 && !(graph.edges.get(id) ?? []).length) node.kind = 'sink';
    const used = [...(tree.uses.get(id) ?? [])].map(item => graph.units.get(item)).filter(Boolean).map(item => /^(__init__|constructor)$/.test(item.name) ? item.qname : item.name);
    if (used.length) node.desc += `. Uses ${used.slice(0, 6).join(', ')}`;
    level.nodes.push(node); nodeOf.set(id, node.id);
  }
  // Each shown step connects to its nearest shown ancestor, so the flow never falls apart; direct calls between
  // shown steps are added as well.
  const seen = new Set();
  const add = (from, to, edge, label) => {
    const key = from + '>' + to;
    if (seen.has(key) || from === to || level.edges.length >= 60) return;
    seen.add(key);
    level.edges.push({ id: builder.edgeId(), from: nodeOf.get(from), to: nodeOf.get(to), label: label.slice(0, 80), ref: edge.ref,
      confidence: edge.confidence, ...(edge.rule ? { rule: edge.rule } : {}) });
  };
  const name = id => graph.units.get(id)?.name ?? '';
  for (const id of visible) {
    if (id === root) continue;
    let ancestor = tree.parent.get(id), through = null;
    while (ancestor && !chosen.has(ancestor)) { through = ancestor; ancestor = tree.parent.get(ancestor); }
    if (!ancestor) continue;
    const edge = through ? tree.via.get(through) : tree.via.get(id);
    add(ancestor, id, edge, through ? `via ${name(through)}` : edge.label ?? 'calls ' + name(id));
  }
  for (const id of visible) for (const edge of graph.edges.get(id) ?? []) if (chosen.has(edge.to)) add(id, edge.to, edge, edge.label ?? 'calls ' + name(edge.to));
  return level;
}

function unitNode(builder, unit, extra = {}) {
  const id = builder.nodeId();
  builder.boxes.push({ id, units: [unit.id], name: unit.qname, kind: unit.kind, path: unit.path, ops: (unit.ops ?? []).slice(0, 6).map(op => op[0]) });
  return { id, label: defaultLabel(unit), kind: 'step', desc: describe(unit), ref: `${unit.path}:${unit.start}`, engine: { unit: unit.id }, ...extra };
}

export function flowMap(graph, entry, { depth = 2, startNode = 0, startEdge = 0, intent = '' } = {}) {
  const builder = new LevelBuilder(graph, { startNode, startEdge }), subgraphs = {};
  const tree = flowTree(graph, entry);
  const root = flowLevel(builder, tree, entry, depth, graph, subgraphs, null, new Set(words(intent)));
  const map = { graph: { ...root, subgraphs, notes: [] }, boxes: builder.boxes, units: tree.order.length, gaps: flowGaps(graph, tree.order) };
  addLinks(map.graph, graph, builder);
  attachFlow(map.graph, graph, builder);
  attachLogic(map.graph, graph, builder);
  return map;
}

// Every floor of a map also gets its Flow layer: the same function, drawn as what happens in order. Floors are shared:
// a Flow step opens the floor Calls already has for that function, or a Flow-only floor when Calls has none.
export function attachFlow(map, graph, builder, { depth = 2, maxFloors = 12 } = {}) {
  if (!graph.files) return;
  const skip = helpers(graph), callsFloors = new Map(), floors = {}, budget = { floors: maxFloors };
  for (const [key, level] of Object.entries(map.subgraphs ?? {})) {
    const first = level.nodes.find(node => node.kind === 'source');
    if (first?.engine?.unit && !callsFloors.has(first.engine.unit)) callsFloors.set(first.engine.unit, key);
  }
  const options = { builder, label: defaultLabel, maxBoxes, skip, floors, callsFloor: unit => callsFloors.get(unit), budget };
  for (const [key, level] of [['root', map], ...Object.entries(map.subgraphs ?? {})]) {
    const first = key === 'root' ? level.nodes[0] : level.nodes.find(node => node.kind === 'source');
    const room = first?.engine?.unit;
    if (!room) continue;
    const before = new Set(Object.keys(floors));
    const flow = flowFloor(graph, room, { ...options, depth: key === 'root' ? depth : 1 });
    if (flow && flow.nodes.length > 1) level.layers = { ...(level.layers ?? {}), flow };
    // A Flow layer too small to keep takes the floors it built with it.
    else for (const k of Object.keys(floors)) if (!before.has(k)) delete floors[k];
  }
  Object.assign(map.subgraphs, floors);
  // Rooms that only Flow shows, and phases, get plain-language names like any other box.
  const named = new Set(builder.boxes.flatMap(box => box.units));
  for (const level of [map, ...Object.values(map.subgraphs ?? {})]) {
    const flow = level.layers?.flow;
    if (!flow) continue;
    for (const node of flow.nodes) {
      if (!node.room || named.has(node.room) || node.kind === 'source') continue;
      const unit = graph.units.get(node.room);
      named.add(node.room);
      builder.boxes.push({ id: node.id, units: [node.room], name: unit.qname, kind: unit.kind, path: unit.path, ops: (unit.ops ?? []).slice(0, 6).map(op => op[0]) });
    }
    for (const group of flow.groups.filter(item => item.kind === 'phase')) {
      const rooms = group.members.map(id => flow.nodes.find(node => node.id === id)?.room).filter(Boolean);
      if (rooms.length) builder.boxes.push({ id: group.id, units: rooms.slice(0, 8), name: 'phase: ' + group.label, kind: 'phase', path: graph.units.get(rooms[0]).path, ops: [] });
    }
  }
  if (map.layers?.flow) map.defaultLayer = 'flow';
}

// The map's function gets its Logic layer: the steps as blocks and the data between them as named arrows. Its insides
// and regions are Logic levels of their own. Logic is the layer a map opens on.
export function attachLogic(map, graph, builder, { depth = 2, maxFloors = 24 } = {}) {
  if (!graph.files) return;
  const skip = helpers(graph), floors = {}, budget = { floors: maxFloors };
  const options = { builder, label: defaultLabel, skip, floors, budget, maxBlocks: maxBoxes };
  const room = map.nodes[0]?.engine?.unit;
  const logic = room ? logicFloor(graph, room, { ...options, depth, levelKey: 'root', story: true }) : null;
  if (!logic || logic.nodes.length < 2) return;
  delete logic.defs;
  map.layers = { ...(map.layers ?? {}), logic };
  for (const floor of Object.values(floors)) delete floor.layers.logic.defs;
  Object.assign(map.subgraphs, floors);
  // Boxes the naming step names: Logic blocks for functions not named elsewhere, calls on objects and libraries
  // (named from the data they take and give), and regions (named from the steps inside them).
  const named = new Set(builder.boxes.flatMap(box => box.units));
  for (const [key, level] of [['root', map], ...Object.entries(map.subgraphs ?? {})]) {
    const logic = level.layers?.logic;
    if (!logic) continue;
    const ownerUnit = graph.units.get(logic.unit);
    for (const node of logic.nodes) {
      const names = list => [...new Set((list ?? []).flatMap(label => label.replace(/ \+\d+$/, '').split(', ')).filter(Boolean))];
      const data = { in: names(node.ins), out: names(node.outs) };
      if (node.room) {
        if (named.has(node.room)) continue;
        const unit = graph.units.get(node.room);
        named.add(node.room);
        builder.boxes.push({ id: node.id, units: [node.room], name: unit.qname, kind: unit.kind, path: unit.path, ops: (unit.ops ?? []).slice(0, 6).map(op => op[0]), data });
      } else if (node.kind === 'component' || node.kind === 'library' || node.kind === 'store') {
        builder.boxes.push({ id: node.id, units: [], name: node.label, kind: node.kind === 'store' ? 'stored field' : node.kind === 'library' ? 'library call' : 'call on an object',
          path: ownerUnit?.path ?? '', ops: [], data, calls: [], context: ownerUnit?.qname ?? '' });
      } else if (node.kind === 'region' && node.group !== 'choice') {
        const inside = map.subgraphs[node.child]?.layers?.logic?.nodes.filter(n => !['input', 'portal', 'result', 'error'].includes(n.kind)).map(n => n.label) ?? [];
        builder.boxes.push({ id: node.id, units: [], name: `part of ${ownerUnit?.qname ?? 'a function'}: ${node.label}`, kind: 'region', path: ownerUnit?.path ?? '', ops: node.when ? [node.when] : [], calls: [...new Set(inside)].slice(0, 10), data });
      }
    }
  }
  if (map.layers?.logic) map.defaultLayer = 'logic';
}

// What the flow could not follow (calls DeNest could not connect) and the libraries it hands work to.
function flowGaps(graph, ids) {
  const missing = new Map(), libraries = new Map();
  for (const id of ids) {
    const unit = graph.units.get(id);
    for (const [name, count] of unit?.gaps ?? []) missing.set(name, (missing.get(name) ?? 0) + count);
    for (const name of unit?.libraries ?? []) libraries.set(name, (libraries.get(name) ?? 0) + 1);
  }
  const top = map => [...map].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return { unresolved: [...missing.values()].reduce((sum, count) => sum + count, 0), examples: top(missing).slice(0, 6), libraries: top(libraries).slice(0, 6) };
}

// A call from a box to a function shown as a box on another level becomes a dashed stand-in for that box, which the
// canvas jumps to on double-click. At most a few per level, so a level never fills up with them.
function addLinks(map, graph, builder, maxPerLevel = 2) {
  const levels = [['root', map], ...Object.entries(map.subgraphs)];
  const home = new Map();
  for (const [key, level] of levels) for (const node of level.nodes) {
    const unit = node.engine?.unit;
    // The first box of an inner level repeats the box it opens from.
    if (!unit || (key !== 'root' && node.kind === 'source') || home.has(unit)) continue;
    home.set(unit, { level: key, node: node.id, label: node.label });
  }
  const levelOf = new Map(levels.flatMap(([key, level]) => level.nodes.map(node => [node.id, key])));
  // Whether a level lies inside a box, at any depth: such a call is already part of that box's own inside.
  const inside = (key, nodeId) => { for (let k = key, seen = 0; k && k !== 'root' && seen < 50; k = levelOf.get(k.slice(4)), seen++) if (k === 'sub:' + nodeId) return true; return false; };
  for (const [key, level] of levels) {
    const here = new Set(level.nodes.map(node => node.engine?.unit)), added = new Set();
    for (const node of [...level.nodes]) for (const edge of graph.edges.get(node.engine?.unit) ?? []) {
      const target = home.get(edge.to);
      if (added.size >= maxPerLevel || level.nodes.length >= maxBoxes + maxPerLevel) break;
      if (key !== 'root' && node.kind === 'source') break;
      if (!target || here.has(edge.to) || added.has(edge.to) || target.level === key || inside(key, target.node) || inside(target.level, node.id)) continue;
      added.add(edge.to);
      const id = builder.nodeId();
      level.nodes.push({ id, label: target.label, kind: 'step', desc: `Shown ${target.level === 'root' ? 'on the top level' : 'inside another block'}. Double-click to go there.`,
        link: { node: target.node, level: target.level } });
      level.edges.push({ id: builder.edgeId(), from: node.id, to: id, label: (edge.label ?? 'calls ' + (graph.units.get(edge.to)?.name ?? '')).slice(0, 80), ref: edge.ref,
        confidence: edge.confidence, ...(edge.rule ? { rule: edge.rule } : {}) });
    }
  }
}

// The overview: areas of the code as black boxes, then files inside each area, then the main functions in each file.
export function overviewMap(graph) {
  const builder = new LevelBuilder(graph), subgraphs = {};
  const units = [...graph.units.values()].filter(unit => unit.kind !== 'class' && !isTest(unit.path));
  const segment = (path, depth) => path.split('/').slice(0, depth).join('/');
  let depth = 1, areas;
  const group = d => { const map = new Map(); for (const unit of units) { const key = unit.path.includes('/') ? segment(unit.path, Math.min(d, unit.path.split('/').length - 1)) : '(root files)'; if (!map.has(key)) map.set(key, []); map.get(key).push(unit); } return map; };
  areas = group(1);
  while (areas.size <= 2 && depth < 3 && [...areas.values()].some(list => list.length > units.length * 0.7)) areas = group(++depth);
  const fold = (map, limit, otherLabel) => {
    const list = [...map].sort((a, b) => b[1].length - a[1].length);
    if (list.length <= limit) return list;
    return [...list.slice(0, limit - 1), [otherLabel, list.slice(limit - 1).flatMap(([, items]) => items)]];
  };
  const level = { nodes: [], edges: [], groups: [] }, covered = new Map();
  for (const [area, list] of fold(areas, maxBoxes, 'Other code')) {
    const id = builder.nodeId(), entries = list.filter(unit => unit.entry);
    builder.boxes.push({ id, units: [], name: area, kind: 'area', path: area, ops: [], entries: entries.slice(0, 8).map(unit => unit.qname) });
    const node = { id, label: area.slice(0, 60), kind: 'step', desc: `${new Set(list.map(unit => unit.path)).size} files, ${list.length} functions${entries.length ? `. Entry points: ${entries.slice(0, 4).map(defaultLabel).join(', ')}` : ''}`, engine: { area } };
    node.child = 'sub:' + id;
    subgraphs['sub:' + id] = filesLevel(builder, graph, list, subgraphs);
    level.nodes.push(node); covered.set(id, new Set(list.map(unit => unit.id)));
  }
  connect(builder, level, covered);
  return { graph: { ...level, subgraphs, notes: [] }, boxes: builder.boxes, units: units.length };
}

function filesLevel(builder, graph, list, subgraphs) {
  const byFile = new Map();
  for (const unit of list) { if (!byFile.has(unit.path)) byFile.set(unit.path, []); byFile.get(unit.path).push(unit); }
  const files = [...byFile].sort((a, b) => b[1].length - a[1].length);
  const shown = files.length <= maxBoxes ? files : [...files.slice(0, maxBoxes - 1), ['Other files', files.slice(maxBoxes - 1).flatMap(([, items]) => items)]];
  const level = { nodes: [], edges: [], groups: [] }, covered = new Map();
  for (const [path, units] of shown) {
    const id = builder.nodeId(), entries = units.filter(unit => unit.entry);
    builder.boxes.push({ id, units: [], name: posix.basename(path), kind: 'file', path, ops: [], entries: entries.slice(0, 8).map(unit => unit.qname) });
    const node = { id, label: posix.basename(path).slice(0, 60), kind: 'step', desc: `${units.length} functions in ${path}${entries.length ? `. Entry points: ${entries.slice(0, 3).map(defaultLabel).join(', ')}` : ''}`,
      ...(path === 'Other files' ? {} : { ref: `${path}:1` }), engine: { file: path } };
    if (units.length) node.engine.expandable = true;
    level.nodes.push(node); covered.set(id, new Set(units.map(unit => unit.id)));
  }
  connect(builder, level, covered);
  return level;
}

// The most connected functions of a file; each opens into its own flow with Map Inside.
export function fileMap(graph, path, { startNode = 0, startEdge = 0 } = {}) {
  const builder = new LevelBuilder(graph, { startNode, startEdge });
  const units = [...graph.units.values()].filter(unit => unit.path === path && unit.kind !== 'class');
  return { graph: { ...unitsLevel(builder, graph, units), subgraphs: {}, notes: [] }, boxes: builder.boxes, units: units.length };
}

function unitsLevel(builder, graph, units) {
  const degree = unit => (graph.edges.get(unit.id)?.length ?? 0) + (graph.incoming.get(unit.id)?.length ?? 0) + (unit.entry ? 5 : 0);
  const shown = [...units].sort((a, b) => degree(b) - degree(a)).slice(0, maxBoxes).sort((a, b) => a.start - b.start);
  const level = { nodes: [], edges: [], groups: [] }, covered = new Map();
  for (const unit of shown) {
    const node = unitNode(builder, unit, unit.entry ? { kind: 'source' } : {});
    if (graph.edges.get(unit.id)?.length) node.engine.expandable = true;
    level.nodes.push(node); covered.set(node.id, new Set([unit.id]));
  }
  connect(builder, level, covered);
  return level;
}
