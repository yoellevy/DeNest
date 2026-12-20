// Fixes an agent makes to a map drawn from code: a step or arrow DeNest missed, or one it drew wrongly. Each one
// quotes the line of code that shows it, and DeNest looks whether the words stand there. Fixes are kept with the map
// by the stable keys of its blocks, so drawing it again keeps the ones whose line is still in the code.
import { allIds, getLevel, levelKeys, nextId } from '../canvas/graph.js';
import { boundedRead } from '../read/scanner.mjs';
import { arrangeLevel } from './layout.mjs';
import { fail } from './maps.mjs';

const squeeze = text => text.replace(/\s+/g, '');
const word = (value, what, max) => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, max) : fail(`${what} must be text`);

export function codeReader(root) {
  const files = new Map();
  return path => {
    if (!files.has(path)) files.set(path, boundedRead(root, path).then(text => text.split(/\r?\n/), () => null));
    return files.get(path);
  };
}
async function proven(read, item, what) {
  const [, path, from, to] = /^(.+?):(\d+)(?:-(\d+))?$/.exec(String(item.at ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')) ?? [];
  if (!path) fail(`${what} needs "at": the path:line that shows it`);
  const lines = await read(path) ?? fail(`${what}: DeNest cannot read ${path}. Give the path from the project folder`), quote = word(item.quote, `${what}: "quote", the code on that line,`, 300);
  const first = Number(from), last = Math.min(Number(to ?? from), first + 40);
  if (first < 1 || first > lines.length) fail(`${what}: ${path} has only ${lines.length} lines`);
  if (squeeze(quote).length < 3) fail(`${what}: quote a little more of the line`);
  if (/^\s*(?:#|\/\/|\*|\/\*)/.test(lines[first - 1]) && first === last) fail(`${what}: ${path}:${first} is a comment, which proves nothing about what runs`);
  if (!squeeze(lines.slice(first - 1, last).join('')).includes(squeeze(quote))) fail(`${what}: "${quote}" does not stand at ${path}:${first}${last > first ? '-' + last : ''}. Quote the code as it is written there`);
  return { ref: `${path}:${first}`, quote };
}

const logicOf = (graph, key) => getLevel(graph, key)?.layers?.logic;
// A level by the keys of the blocks that open into it, from the top.
function pathOf(graph, key) {
  const path = [];
  for (let at = key; at !== 'root';) {
    const owner = at.slice(4), above = levelKeys(graph).find(k => logicOf(graph, k)?.nodes.some(n => n.id === owner));
    if (!above) return null;
    path.unshift(logicOf(graph, above).nodes.find(n => n.id === owner).key);
    at = above;
  }
  return path;
}
function levelAt(graph, path) {
  let key = 'root';
  for (const step of path) { key = logicOf(graph, key)?.nodes.find(n => n.key === step)?.child; if (!key || !logicOf(graph, key)) return null; }
  return key;
}
function dropInside(graph, key) {
  for (const n of logicOf(graph, key)?.nodes ?? []) if (n.child) dropInside(graph, n.child);
  delete graph.subgraphs[key];
}
const ports = layer => { for (const n of layer.nodes) { n.ins = [...new Set(layer.edges.filter(e => e.to === n.id).map(e => e.label ?? ''))]; n.outs = [...new Set(layer.edges.filter(e => e.from === n.id).map(e => e.label ?? ''))]; } };

// Puts one kept fix on a graph. False when the map no longer has what it speaks of.
function put(graph, fix) {
  const key = levelAt(graph, fix.level), layer = key && logicOf(graph, key), byKey = name => layer?.nodes.find(n => n.key === name);
  if (!layer) return false;
  const fixed = { ref: fix.ref, quote: fix.quote, ...(fix.why ? { why: fix.why } : {}) };
  if (fix.op === 'add') {
    if (byKey(fix.key)) return key;
    const id = nextId('n', allIds(graph)), frame = fix.frame && layer.groups.find(g => g.key === fix.frame);
    if (fix.frame && !frame) return false;
    layer.nodes.push({ id, key: fix.key, kind: fix.kind, label: fix.label, desc: fix.desc, ...(fix.brief ? { brief: fix.brief } : {}), ...(fix.when ? { when: fix.when } : {}), ref: fix.ref, descEdited: true, fixed, ins: [], outs: [] });
    if (frame) for (const g of layer.groups.filter(g => frame.members.every(m => g.members.includes(m)) && g !== frame)) g.members.push(id);
    if (frame) frame.members.push(id);
    return key;
  }
  if (fix.op === 'remove') {
    const n = byKey(fix.key);
    if (!n) return key;
    if (n.child) dropInside(graph, n.child);
    layer.nodes = layer.nodes.filter(m => m !== n);
    layer.edges = layer.edges.filter(e => e.from !== n.id && e.to !== n.id);
    for (const g of layer.groups) g.members = g.members.filter(m => m !== n.id);
    layer.groups = layer.groups.filter(g => g.members.length);
    // Dotted ends that led to it lead to the block they are inside of.
    for (const k of levelKeys(graph)) for (const m of logicOf(graph, k)?.nodes ?? []) if (m.link?.node === n.id) m.link = { level: key, node: k.slice(4) };
    return key;
  }
  const from = byKey(fix.from), to = byKey(fix.to);
  if (!from || !to) return fix.op === 'cut' ? key : false;
  if (fix.op === 'cut') { layer.edges = layer.edges.filter(e => !(e.from === from.id && e.to === to.id && (fix.label == null || e.label === fix.label))); return key; }
  const old = layer.edges.find(e => e.from === from.id && e.to === to.id && (e.label ?? '') === fix.label);
  if (!old) {
    layer.edges = layer.edges.filter(e => !(e.kind === 'order' && e.from === from.id && e.to === to.id));
    layer.edges.push({ id: nextId('e', allIds(graph)), from: from.id, to: to.id, kind: fix.label ? 'data' : 'order', names: fix.label ? [fix.label] : [], label: fix.label, fixed });
  }
  return key;
}
async function arrange(graph, keys) { for (const key of keys) { const layer = logicOf(graph, key); ports(layer); await arrangeLevel(layer); } }

// The agent's new fixes, checked and put on the graph.
export async function applyFixes(root, graph, { add = [], connect = [], remove = [], ...rest }) {
  if (Object.keys(rest).length) fail(`Unknown: ${Object.keys(rest).join(', ')}. Use add, connect and remove`);
  if (!add.length && !connect.length && !remove.length) fail('Say what to add, connect or remove');
  if (graph.engine?.mode !== 'flow' || !logicOf(graph, 'root')) fail('Only a map of one flow drawn from code can be fixed. Maps of instructions are drafted again: denest draft');
  const read = codeReader(root), fresh = new Map(), touched = new Set(), kept = graph.fixes ??= [];
  const where = id => {
    if (fresh.has(id)) return fresh.get(id);
    const level = levelKeys(graph).find(key => logicOf(graph, key)?.nodes.some(n => n.id === id)) ?? fail(`${id} is not a block on this map`, 404);
    return { level, key: logicOf(graph, level).nodes.find(n => n.id === id).key };
  };
  const keep = fix => { const key = put(graph, fix); if (!key) fail('That part of the map is gone. Read the map again'); kept.push(fix); touched.add(key); };
  for (const item of add) {
    const id = /^[a-z][a-z0-9_-]{0,30}$/i.test(item.id ?? '') ? item.id : fail('Each added step needs an "id" of letters and digits, to name it in "connect"'), what = `Step ${id}`;
    if (fresh.has(id) || [...allIds(graph)].includes(id)) fail(`${id} is already used on this map. Choose another id`);
    const kind = item.kind ?? 'step', level = item.level ?? 'root';
    if (!['step', 'input', 'result', 'error'].includes(kind)) fail(`${what}: kind is step, input, result or error`);
    if (!logicOf(graph, level)) fail(`${what}: there is no level ${level}`);
    const frame = item.frame && (logicOf(graph, level).groups.find(g => g.id === item.frame) ?? fail(`${what}: there is no frame ${item.frame} on ${level}`)), place = await proven(read, item, what);
    let key = `fix:${kind}:${id}`;
    while (kept.some(fix => fix.key === key)) key += "'";
    keep({ op: 'add', level: pathOf(graph, level), key, kind, label: word(item.name, `${what}: the name`, 60), desc: word(item.desc, `${what}: the description`, 600), ...(item.brief ? { brief: word(item.brief, `${what}: the brief`, 90) } : {}),
      ...(item.when ? { when: word(item.when, `${what}: the condition`, 60) } : {}), ...(frame ? { frame: frame.key } : {}), ...place });
    fresh.set(id, { level, key });
  }
  for (const item of connect) {
    const what = `Arrow ${item.from} → ${item.to}`, from = where(item.from), to = where(item.to);
    if (from.level !== to.level) fail(`${what}: both blocks must be on the same level`);
    if (from.key === to.key) fail(`${what}: an arrow joins two blocks`);
    keep({ op: 'connect', level: pathOf(graph, from.level), from: from.key, to: to.key, label: item.data ? word(item.data, `${what}: the data`, 60) : '', ...await proven(read, item, what) });
  }
  for (const item of remove) {
    const why = word(item.why, 'Each removal needs "why": what the code does instead', 200);
    if (item.block) { const { level, key } = where(item.block); keep({ op: 'remove', level: pathOf(graph, level), key, why, ...await proven(read, item, `Removing ${item.block}`) }); continue; }
    const from = where(item.from), to = where(item.to), what = `Removing ${item.from} → ${item.to}`;
    if (!logicOf(graph, from.level).edges.some(e => e.from === item.from && e.to === item.to && (item.data == null || e.label === item.data))) fail(`${what}: there is no such arrow`);
    keep({ op: 'cut', level: pathOf(graph, from.level), from: from.key, to: to.key, ...(item.data != null ? { label: item.data } : {}), why, ...await proven(read, item, what) });
  }
  // A step no arrow reaches tells the reader nothing about when it runs.
  for (const [id, { level, key }] of fresh) {
    const layer = logicOf(graph, level), n = layer.nodes.find(m => m.key === key);
    if (n && !layer.edges.some(e => e.to === n.id || (n.kind !== 'result' && n.kind !== 'error' && e.from === n.id))) fail(`Step ${id} is joined to nothing. Give it an arrow in "connect", from the step it comes after`);
  }
  await arrange(graph, touched);
  return graph;
}

// A map drawn again: the fixes whose line is still in the code stay, at its new place.
export async function keepFixes(root, graph, fixes = []) {
  const read = codeReader(root), gone = [], touched = new Set();
  graph.fixes = [];
  for (const fix of fixes) {
    const [, path, was] = /^(.+):(\d+)$/.exec(fix.ref), lines = await read(path) ?? [], quote = squeeze(fix.quote);
    const at = lines.map((_, i) => i + 1).filter(i => squeeze(lines.slice(i - 1, i + 2).join('')).includes(quote) && !squeeze(lines.slice(i, i + 2).join('')).includes(quote)).sort((a, b) => Math.abs(a - was) - Math.abs(b - was))[0];
    const next = at && { ...fix, ref: `${path}:${at}` }, key = next && put(graph, next);
    if (key) { graph.fixes.push(next); touched.add(key); } else gone.push(fix.label || fix.why || 'an arrow');
  }
  await arrange(graph, [...touched].filter(key => logicOf(graph, key)));
  if (!graph.fixes.length) delete graph.fixes;
  return gone;
}
