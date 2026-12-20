// The maps of one project: made, opened step by step, redrawn and corrected. Works on a store with read() and
// commit(operations, revision), which the local server and the commands both have (src/server).
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { allIds, getLevel, levelKeys, nextId, validateGraph } from '../canvas/graph.js';
import { applyNames, baseOf, currentGraph, fail, findNode, layerNodes, levels, pendingRequests, unitOf } from './maps.mjs';
import { compareGraph } from './compare.mjs';
export { applyNames };
import { boundedRead } from '../read/scanner.mjs';
import { carryEdits, crosses } from './carry.mjs';
import { exactUnit } from './units.mjs';
import { draftGraph, recheckDraft } from './draft.mjs';
import { arrangeLevel } from './layout.mjs';
import { applyFixes, keepFixes } from './fix.mjs';
import { checkLevel } from './check.mjs';
import { map as drawMap, expand, locate, readProject, readCorrections, correctionsFile, dataFolder, withProject } from './index.mjs';

const numbered = (ids, letter) => Math.max(0, ...[...ids].map(id => Number(new RegExp(`^${letter}(\\d+)$`).exec(id)?.[1] ?? 0)));
const nextVersion = (docs, id) => 'v' + (Math.max(0, ...Object.keys(docs).filter(path => path.startsWith(baseOf(id) + 'graphs/')).map(path => Number(path.split('/').at(-1).slice(1)) || 0)) + 1);

// Several writers can meet (the page, the server, a command): read again and retry instead of overwriting.
async function write(store, change) {
  for (let left = 4; ; left--) {
    const state = await store.read(), { operations, result } = await change(state.docs);
    try { if (operations.length) await store.commit(operations, state.revision); return result; }
    catch (error) { if (error.status !== 409 || !left) throw error; }
  }
}
function publish(docs, id, graph, summary) {
  const base = baseOf(id), version = nextVersion(docs, id);
  return { version, operations: [
    { op: 'create', path: base + 'graphs/' + version, data: { ...graph, id: version, parent: docs[base + 'meta/main']?.currentVersion ?? null, author: 'denest' } },
    { op: 'update', path: base + 'meta/main', data: { currentVersion: version, status: 'waiting_user', statusText: summary.slice(0, 200), summary } }] };
}
// While the agent still compares a new map with the code, the page says so and asks the developer to wait. It ends when
// the agent says the map agrees with the code and every step on the top level is explained. step: compare, fix, explain.
const toExplain = graph => graph.layers?.logic ? checkLevel(graph.layers.logic).silent.length : 0;
const checking = (docs, id, graph, step, start = false) => {
  const was = docs[baseOf(id) + 'meta/main']?.checking;
  if ((!was && !start) || graph.engine?.mode !== 'flow' || !graph.layers?.logic) return {};
  return { checking: graph.engine.reviewed && !toExplain(graph) ? null : { step, since: start || !was ? Date.now() : was.since, at: Date.now() } };
};
const says = (operations, more) => { Object.assign(operations[1].data, more); return operations; };
const handled = (id, requestId, response) => ({ op: 'update', path: `${baseOf(id)}events/${requestId}`, data: { handled: true, completedAt: Date.now(), response } });

export async function createMap({ root, store }, intent = '', { check = false } = {}) {
  const drawn = await drawMap(root, intent), id = 'p' + randomUUID().replaceAll('-', '').slice(0, 12), at = Date.now();
  const title = (intent.replace(/\s+/g, ' ').trim() || 'Overview').slice(0, 60);
  await write(store, docs => ({ operations: [
    { op: 'create', path: `pipelines/${id}/graphs/v1`, data: { ...applyNames(drawn.graph, docs['meta/names']), id: 'v1', parent: null, author: 'denest' } },
    { op: 'create', path: `pipelines/${id}/meta/main`, data: { title, target: '', currentVersion: 'v1', status: 'waiting_user', statusText: '', summary: drawn.summary, progress: {}, createdAt: at, ...(check ? checking({}, id, drawn.graph, 'compare', true) : {}) } },
    { op: 'create', path: `pipelines/${id}`, data: { title, createdAt: at, deleted: false } }] }));
  return { id, title, ...drawn };
}

// A map of instructions, as the agent read them and DeNest checked them. With map: that map, read again.
export async function createDraft({ root, store }, wording, { map: into = null, request = null, note = '' } = {}) {
  const { graph, title } = await draftGraph(root, wording), at = Date.now(), id = into ?? 'p' + randomUUID().replaceAll('-', '').slice(0, 12), summary = `Read from ${graph.engine.sources.join(', ')}.`;
  if (!into) {
    await write(store, docs => ({ operations: [
      { op: 'create', path: `pipelines/${id}/graphs/v1`, data: { ...graph, id: 'v1', author: 'claude' } },
      { op: 'create', path: `pipelines/${id}/meta/main`, data: { title, target: '', currentVersion: 'v1', status: 'waiting_user', statusText: '', summary, progress: {}, createdAt: at } },
      { op: 'create', path: `pipelines/${id}`, data: { title, createdAt: at, deleted: false } }] }));
    return { id, title, graph };
  }
  return write(store, async docs => {
    const before = currentGraph(docs, id);
    if (before?.engine?.mode !== 'draft') fail('That map was drawn from code. Use denest redraw for it');
    const sent = request && pendingRequests(docs).find(item => item.id === request);
    if (request && !sent) fail(`There is no open request ${request}`, 404);
    if (sent && sent.graph.engine?.factsVersion === graph.engine.factsVersion) fail('The instructions have not changed since this map was read, so the request stays open. Draft again after your edits are saved');
    const next = structuredClone(graph);
    carryEdits(before, next);
    const { version, operations } = publish(docs, id, { ...next }, note || 'Your agent read the instructions again.');
    operations[0].data.author = 'claude';
    return { operations: [...operations, ...(request ? [handled(id, request, note || 'Done')] : [])], result: { id, title, graph: next, version } };
  });
}

// One flow in two branches, as a map of its own that the developer closes when done. from: the map it is about.
export async function createComparison({ root, store }, base, { head = null, intent = '', from = null } = {}) {
  const { docs } = await store.read(), source = from && currentGraph(docs, from);
  if (source && source.engine?.mode !== 'flow') fail('Compare a map that was drawn from one flow of code, or name the flow');
  const drawn = await compareGraph(root, base, { head, intent: source ? source.engine.intent ?? '' : intent, entry: source?.engine.entry ?? null, from: source, names: docs['meta/names'] });
  if (drawn.same) return drawn;
  const id = 'p' + randomUUID().replaceAll('-', '').slice(0, 12), at = Date.now(), flow = source ? docs['pipelines/' + from].title : intent.trim() || drawn.unit.qname, title = `${drawn.compare.head.replace(/ \(.*/, '')} vs ${drawn.compare.base}: ${flow}`.slice(0, 80);
  if (from) drawn.graph.engine.compare.map = from;
  await write(store, () => ({ operations: [
    { op: 'create', path: `pipelines/${id}/graphs/v1`, data: { ...drawn.graph, id: 'v1', parent: null, author: 'denest' } },
    { op: 'create', path: `pipelines/${id}/meta/main`, data: { title, target: '', currentVersion: 'v1', status: 'waiting_user', statusText: '', summary: '', progress: {}, createdAt: at } },
    { op: 'create', path: `pipelines/${id}`, data: { title, createdAt: at, deleted: false } }] }));
  return { id, title, ...drawn };
}
export async function closeMap({ store }, id) { await store.commit([{ op: 'update', path: 'pipelines/' + id, data: { deleted: true, deletedAt: Date.now() } }]); }

function attachInside(graph, node, { nodes, edges, groups, subgraphs, layers }) {
  node.child = 'sub:' + node.id;
  graph.subgraphs = { ...(graph.subgraphs ?? {}), ...subgraphs, [node.child]: { nodes, edges, groups, ...(layers ? { layers } : {}) } };
  if (node.engine) delete node.engine.expandable;
  delete node.expandable;
}
// Null when there are no steps to show: an empty level helps nobody.
async function insideOf(root, graph, source) {
  const ids = allIds(graph), inner = await expand(root, source, { startNode: numbered(ids, 'n'), startEdge: numbered(ids, 'e') });
  const steps = (inner?.layers?.logic?.nodes ?? []).filter(node => !node.portal && !['input', 'result', 'error', 'store'].includes(node.kind));
  return steps.length || inner?.nodes.length > 1 ? inner : null;
}

// Opens a block: its inside is drawn from the code and saved as the block's inner level.
export async function openInside({ root, store }, id, nodeId, requestId = null) {
  const { docs } = await store.read(), graph = currentGraph(docs, id), node = graph && findNode(graph, nodeId);
  if (!node) fail('That block is not on this map any more', 404);
  const done = text => requestId ? [handled(id, requestId, text)] : [];
  if (node.child && layerNodes(graph.subgraphs?.[node.child] ?? {}).length) { if (requestId) await store.commit(done('Already open')); return; }
  const source = node.engine?.unit || node.engine?.file ? node.engine : node.room ? { unit: node.room } : locate((await readProject(root)).graph, node);
  if (!source) fail(node.kind === 'library' ? `${node.label} runs code of a library, which is not part of this project` : `DeNest could not find the code behind "${node.label}". Give the block a code reference (path:line)`);
  const inner = await insideOf(root, graph, source);
  if (!inner) fail(`${node.label} has no steps to open: it calls no other code`);
  await write(store, docs => {
    if (docs[baseOf(id) + 'meta/main'].currentVersion !== graph.id) fail('The map changed meanwhile; open the block again');
    const next = structuredClone(graph);
    attachInside(next, findNode(next, nodeId), inner);
    const { operations } = publish(docs, id, applyNames(next, docs['meta/names']), '');
    return { operations: [...operations, ...done(`Mapped inside ${node.label}`)] };
  });
}

// The same map again from the code as it is now. Names, looks, notes, places and opened blocks stay; sketched changes
// go, because the code has them now. The version before it stays in History.
export const refresh = (project, id, options) => withProject(project.root, () => redraw(project, id, options));
async function redraw({ root, store }, id, { summary = null, requestIds = [], check = false, step = 'compare' } = {}) {
  const { docs } = await store.read(), before = currentGraph(docs, id);
  if (!before) fail('That map does not exist', 404);
  const close = requestIds.map(item => handled(id, item, summary ?? 'Done'));
  if (before.engine?.mode === 'compare') {
    const { asked, map: about } = before.engine.compare, drawn = await compareGraph(root, asked.base, { head: asked.head, entry: before.engine.entry, from: about ? currentGraph(docs, about) : null, names: docs['meta/names'] });
    if (about) drawn.graph.engine.compare.map = about;
    return write(store, latest => { const { version, operations } = publish(latest, id, drawn.graph, summary ?? 'Compared again.'); return { operations: [...operations, ...close], result: { redrawn: true, graph: drawn.graph, version, changed: true } }; });
  }
  if (before.engine?.mode === 'draft') return write(store, async docs => {
    const { graph, gone } = await recheckDraft(root, before), text = summary ?? (gone.length ? `The file no longer says: ${gone.join(', ')}.` : 'Every block is still in the file.');
    const { version, operations } = publish(docs, id, graph, text);
    return { operations: [...operations, ...close], result: { redrawn: true, draft: true, graph, version, gone, changed: gone.length > 0 } };
  });
  if (before.engine?.mode !== 'flow') {
    await write(store, () => ({ operations: [...close, { op: 'update', path: baseOf(id) + 'meta/main', data: { status: 'waiting_user', statusText: summary ?? '' } }] }));
    return { redrawn: false, graph: before };
  }
  const { graph, summary: start, notSeen } = await drawMap(root, before.engine.intent ?? '', { from: before.engine.entry });
  // Blocks that were open open again, when they are still there.
  const had = new Set(levels(before).flatMap(layerNodes).filter(node => node.child && unitOf(node) && layerNodes(before.subgraphs?.[node.child] ?? {}).length).map(unitOf));
  for (let round = 0, left = 12; left > 0 && round < 4; round++) {
    const closed = levels(graph).flatMap(layerNodes).filter(node => !node.child && !node.link && had.has(unitOf(node)));
    if (!closed.length) break;
    for (const node of closed.slice(0, left)) {
      left--; had.delete(unitOf(node));
      const inner = await insideOf(root, graph, { unit: unitOf(node) });
      if (inner) attachInside(graph, node, inner);
    }
  }
  return write(store, async docs => {
    if (docs[baseOf(id) + 'meta/main'].currentVersion !== before.id) fail('The map changed meanwhile; try again');
    applyNames(graph, docs['meta/names']);
    const fixesGone = await keepFixes(root, graph, before.fixes);
    carryEdits(before, graph);
    if (before.words) graph.words = before.words;
    applyNames(graph); // dotted ends follow the names that were carried
    for (const { layers } of levels(graph)) if ((layers?.logic?.groups.some(g => g.by === 'agent') || layers?.logic?.nodes.some(n => n.side || n.brief)) && !layers.logic.nodes.some(n => n.moved)) await arrangeLevel(layers.logic);
    const gone = !graph.engine || graph.engine.entry !== before.engine.entry;
    const { version, operations } = publish(docs, id, graph, [summary, gone ? start : null].filter(Boolean).join(' ') || 'Drawn again from the code.');
    says(operations, checking(docs, id, graph, step, check));
    return { operations: [...operations, ...close], result: { redrawn: true, graph, version, notSeen, fixesGone, changed: outline(before) !== outline(graph), ...(gone ? { moved: start } : {}) } };
  });
}
const outline = graph => levels(graph).map(level => (level.layers?.logic?.nodes ?? []).filter(n => n.by !== 'user').map(n => [n.ref ?? n.label, n.kind, n.when ?? ''].join('|')).join('\n')).sort().join('\n\n');

// Closing a request for code on code that has not changed would lose it, so that has to be said: unchanged.
export async function finishRequest(project, requestId, note = '', { unchanged = false, check = false } = {}) {
  const { docs } = await project.store.read(), request = pendingRequests(docs).find(item => item.id === requestId);
  if (!request) fail(`There is no open request ${requestId}`, 404);
  // What was marked to remove and is still in the code is said plainly.
  const asked = (request.brief?.sketch?.removed ?? []).filter(item => item.kind === 'block').map(item => findNode(request.graph, item.id)).filter(node => node && unitOf(node));
  const summary = note || (request.type === 'explain' ? 'Your agent answered your question.' : 'Your agent made the change.');
  if (request.type === 'explain') { await project.store.commit([handled(request.map, requestId, summary), { op: 'update', path: baseOf(request.map) + 'meta/main', data: { statusText: summary.slice(0, 200) } }]); return { map: request.map, redrawn: false }; }
  if (!unchanged && request.graph.engine?.mode === 'draft') fail(`This map was read from ${request.graph.engine.sources.join(', ')}. After your edits are saved, read it again: denest draft --request ${requestId} (the same ids for steps that stay)`);
  if (!unchanged && request.graph.engine?.mode !== 'compare' && request.graph.engine?.factsVersion === (await readProject(project.root)).version)
    fail('The code has not changed since this map was drawn, so the request stays open. Run done after your edits are saved. If no change is needed, add --unchanged and say why with --note');
  const result = await refresh(project, request.map, { summary, requestIds: [requestId], check: check && !unchanged });
  const left = new Set(levels(result.graph).flatMap(level => level.layers?.logic?.nodes ?? []).map(unitOf));
  return { map: request.map, ...result, stillThere: asked.filter(node => left.has(unitOf(node))).map(node => node.label) };
}

// Plain names for blocks: kept per function, so every map and every redraw has them.
export async function nameBlocks({ store }, id, names) {
  await write(store, docs => {
    const graph = structuredClone(currentGraph(docs, id)), known = { ...docs['meta/names'] };
    for (const { block, label, desc } of names) {
      const node = findNode(graph, block);
      if (!node) fail(`Block ${block} is not on this map`, 404);
      if (!unitOf(node)) fail(`Block ${block} (${node.label}) does not stand for a function of this project, so it keeps its code name`);
      known[unitOf(node)] = { label: label.slice(0, 60), ...(desc ? { desc: desc.slice(0, 300) } : {}) };
    }
    return { operations: [{ op: 'set', path: 'meta/names', data: known }, ...publish(docs, id, applyNames(graph, known), 'Your agent gave blocks plain names.').operations] };
  });
}

// Makes a map easier to read, as the agent words it: names and descriptions for blocks and frames, and steps gathered
// into sections that show as one block and open. Only wording and grouping: no step, arrow, loop or path is added,
// taken away or moved into another path, and the code name stays with each block. What the developer named stays.
export async function refineMap({ store }, id, { title, blocks = {}, data = {}, sections = [], side = null, ...rest }) {
  if (Object.keys(rest).length) fail(`Unknown: ${Object.keys(rest).join(', ')}. Use title, blocks, data, sections and side`);
  const text = (value, what, max) => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, max) : fail(`${what} must be text`);
  return write(store, async docs => {
    const current = currentGraph(docs, id), graph = structuredClone(current), all = levels(graph), kept = [], worded = new Set();
    const items = all.flatMap(level => [...layerNodes(level), ...(level.layers?.logic?.groups ?? [])]);
    for (const [key, { name, brief, desc, when, ...other }] of Object.entries(blocks)) {
      if (Object.keys(other).length) fail(`${key}: unknown ${Object.keys(other).join(', ')}. Use name, brief, desc and when`);
      const item = items.find(entry => entry.id === key) ?? fail(`${key} is not on this map`, 404);
      if (item.by === 'user' || (item.renamedFrom && item.namedBy !== 'agent')) { kept.push(item.label); continue; }
      if (name) { item.renamedFrom ??= item.label; item.label = text(name, `The name of ${key}`, 60); item.namedBy = 'agent'; if (item.renamedFrom === item.label) { delete item.renamedFrom; delete item.namedBy; } }
      if (when) { if (!item.when) fail(`${key} has no condition to name`); item.whenName = text(when, `The condition of ${key}`, 40); }
      if (desc) { item.desc = text(desc, `The description of ${key}`, 600); item.descEdited = true; }
      // The line a block shows under its name. Blocks with one are larger, so the level is placed again.
      if (brief) {
        const layer = all.map(level => level.layers?.logic).find(logic => logic?.nodes.includes(item));
        // Inputs, ends and frames have no room for it: their description says it.
        if (layer && !['input', 'portal', 'result', 'error'].includes(item.kind)) { item.brief = text(brief, `The brief of ${key}`, 90); worded.add(layer); }
        else if (!desc && !item.descEdited) { item.desc = text(brief, `The brief of ${key}`, 90); item.descEdited = true; }
      }
    }
    // Words for the data on the arrows, by its name in the code.
    const carried = new Set(all.flatMap(level => level.layers?.logic?.edges ?? []).flatMap(e => [e.label, ...String(e.label ?? '').split(', ')]));
    for (const [code, name] of Object.entries(data)) {
      if (!carried.has(code)) fail(`No arrow on this map carries "${code}"`);
      graph.words = { ...graph.words, [code]: text(name, `The name of ${code}`, 40) };
    }
    const touched = new Set(worded);
    const found = sections.map(section => {
      const name = text(section.name, 'The name of a section', 60), members = [...new Set(section.blocks ?? [])];
      const layer = all.map(level => level.layers?.logic).find(logic => logic?.nodes.some(n => n.id === members[0]));
      const strange = members.find(key => !layer?.nodes.some(n => n.id === key));
      if (!layer || strange) fail(`Section "${name}": ${strange ?? 'no block'} is not on the same Logic level as its other blocks`);
      if (members.length < 2) fail(`Section "${name}" needs at least two blocks; name the block itself instead`);
      if (members.some(key => ['input', 'portal', 'result', 'error'].includes(layer.nodes.find(n => n.id === key).kind))) fail(`Section "${name}": inputs and results stay outside sections`);
      touched.add(layer);
      return { layer, name, members, brief: section.brief && text(section.brief, 'The brief of a section', 36), desc: section.desc && text(section.desc, 'A description', 300), open: !!section.open };
    });
    // Side details of a level: the given list replaces the one before it there.
    if (side) {
      const logics = all.map(level => level.layers?.logic).filter(Boolean), owner = key => logics.find(logic => logic.nodes.some(n => n.id === key)) ?? fail(`${key} is not a block on a Logic level of this map`, 404);
      const levelsOf = new Set(side.length ? side.map(owner) : logics);
      for (const layer of levelsOf) { touched.add(layer); for (const n of layer.nodes) delete n.side; }
      for (const key of side) {
        const n = owner(key).nodes.find(item => item.id === key);
        if (['result', 'error'].includes(n.kind)) fail(`${n.label}: how the flow ends is never a side detail`);
        n.side = true;
      }
      for (const layer of levelsOf) if (!layer.nodes.some(n => !n.side && !['input', 'portal', 'result', 'error'].includes(n.kind))) fail('That would leave no step on the level');
    }
    // New sections replace the agent's earlier ones on the same level.
    for (const layer of new Set(found.map(item => item.layer))) layer.groups = layer.groups.filter(g => g.by !== 'agent');
    for (const { layer, name, members, brief, desc, open } of found) {
      const cut = layer.groups.find(g => !g.removed && (crosses(g.members, members) || (g.by === 'agent' && g.members.some(key => members.includes(key)))));
      if (cut) fail(`Section "${name}" would cut through "${cut.label}" (${cut.members.join(', ')}). Keep a section fully inside or around it`);
      layer.groups.push({ id: nextId('g', allIds(graph)), kind: 'plain', by: 'agent', label: name, ...(brief ? { brief } : {}), ...(desc ? { desc } : {}), ...(open ? {} : { folded: true }), members });
    }
    applyNames(graph, docs['meta/names']);
    for (const layer of touched) await arrangeLevel(layer);
    const check = validateGraph({ ...graph, id: 'check' });
    if (!check.ok) fail('That would make an invalid map: ' + check.errors[0]);
    const { version, operations } = publish(docs, id, graph, '');
    says(operations, checking(docs, id, graph, 'explain'));
    if (title) { const name = text(title, 'The title', 60); operations.push({ op: 'update', path: baseOf(id) + 'meta/main', data: { title: name } }, { op: 'update', path: 'pipelines/' + id, data: { title: name } }); }
    return { operations, result: { version, graph, kept, levels: levelKeys(graph).filter(key => touched.has(getLevel(graph, key).layers?.logic)) } };
  });
}

// What the agent found wrong on a map when it read the code: each fix quotes the line that shows it.
export async function fixMap({ root, store }, id, fixes) {
  return write(store, async docs => {
    const graph = structuredClone(currentGraph(docs, id));
    await applyFixes(root, graph, fixes);
    delete graph.engine.reviewed;
    const check = validateGraph({ ...graph, id: 'check' });
    if (!check.ok) fail('That would make an invalid map: ' + check.errors[0]);
    const { version, operations } = publish(docs, id, graph, 'Your agent fixed this map from the code.');
    says(operations, checking(docs, id, graph, 'fix'));
    return { operations, result: { version, graph } };
  });
}
// The agent read the code and says the map agrees with it.
export async function reviewMap({ store }, id, note = '') {
  return write(store, docs => {
    const graph = structuredClone(currentGraph(docs, id));
    if (!graph.engine) fail('Only a map drawn from code is compared with it');
    graph.engine.reviewed = { note: note.slice(0, 300), at: Date.now() };
    const { version, operations } = publish(docs, id, graph, 'Your agent compared this map with the code.');
    says(operations, checking(docs, id, graph, 'explain'));
    return { operations, result: { version, graph, left: toExplain(graph) } };
  });
}

// ---------- corrections: what a call in the code really runs, checked against the code before it is kept ----------

// Whether each name stands at the lines given as evidence. Imports, comments and the definition itself prove nothing.
async function checkEvidence(root, evidence, names) {
  const places = [], lines = [];
  for (const place of evidence) {
    const [, path, from, to] = /^(.+?):(\d+)(?:-(\d+))?$/.exec(String(place).trim().replaceAll('\\', '/').replace(/^\.\//, '')) ?? [];
    if (!path) fail(`Give evidence as path:line, from the project folder: ${place}`);
    const text = await boundedRead(root, path).catch(() => fail(`DeNest cannot read ${path}. Give the path from the project folder`));
    const all = text.split(/\r?\n/), first = Number(from), last = Math.min(Number(to ?? from), first + 60);
    if (first < 1 || first > all.length) fail(`${path} has only ${all.length} lines`);
    places.push(`${path}:${first}${last > first ? '-' + last : ''}`);
    lines.push(...all.slice(Math.max(0, first - 2), last + 1).filter(line => !/^\s*(?:import\b|from\s+\S+\s+import\b|#|\/\/)/.test(line)));
  }
  const escaped = name => name.replace(/[$]/g, '\\$&');
  return { places, named: names.map(name => lines.some(line => new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`).test(line)
    && !new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:class|def|function)\\s+${escaped(name)}\\b`).test(line))) };
}

async function saveCorrections(root, items) {
  await mkdir(dataFolder(root), { recursive: true });
  const file = correctionsFile(root), temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ items }, null, 2) + '\n');
  await rename(temporary, file);
}

// items: what calls really run, [{ block | inside and call, runs: [{ code, key? }], by, evidence, said }]. All of them
// are checked before any is kept, and the map is drawn again once.
export async function correctAll(project, { map: id, items, request = null }) {
  const { root, store } = project, { graph } = await readProject(root), { docs } = await store.read(), facts = [], told = [];
  for (const { block, inside, call, runs, by = null, evidence = [], said = '' } of items) {
    const node = block && findNode(currentGraph(docs, id), block);
    if (block && !node) fail(`Block ${block} is not on this map`, 404);
    if (node && !node.call) fail('This block does not stand for a call, so there is nothing to correct. Name the block of the call itself, or give --in and --call');
    const at = node ? graph.units.get(node.call.in) : exactUnit(graph, inside);
    if (!at) fail('The function this call is in is no longer in the code');
    const place = node ? node.call.place : call.replace(/^(?:self|this)\./, 'this.').replace(/\(.*$/, '');
    const units = runs.map(run => exactUnit(graph, run.code));
    if (units.every(unit => unit.id === at.id)) fail('That is the function the call is in, not what the call runs');
    const proof = unit => ['forward', '__call__', '__init__', 'constructor'].includes(unit.name) ? unit.qname.split('.').at(-2) ?? unit.name : unit.name;
    const { places, named } = await checkEvidence(root, evidence, units.map(proof));
    const fact = { id: 't' + randomUUID().slice(0, 8), in: at.id, place, runs: units.map((unit, i) => ({ ...(runs[i].key ? { key: runs[i].key } : {}), unit: unit.id })), ...(by ? { by } : {}),
      checked: named.every(Boolean), evidence: places, from: said ? 'developer' : 'agent', ...(said ? { words: said.slice(0, 300) } : {}), at: Date.now() };
    // One fact per place: the newest replaces the one before it.
    const scope = unit => place.startsWith('this.') ? unit.path + '::' + unit.qname.split('.').slice(0, -1).join('.') : unit.id, same = old => old.place === place && graph.units.has(old.in) && scope(graph.units.get(old.in)) === scope(at);
    if (facts.some(item => same(item.fact))) fail(`Two corrections speak of ${node?.call.name ?? call} in ${at.qname}, and DeNest keeps one for each call name. Where the same call runs different things, use denest fix`);
    facts.push({ fact, same });
    told.push({ id: fact.id, checked: fact.checked, places, unconfirmed: units.filter((_, i) => !named[i]).map(unit => unit.qname),
      understood: `${node?.call.name ?? call} in ${at.qname} ${units.length > 1 ? 'can be' : 'runs'} ${units.map((unit, i) => `${runs[i].key ? runs[i].key + ' → ' : ''}${unit.qname}`).join(', ')}${by ? `, decided by ${by}` : ''}` });
  }
  await saveCorrections(root, [...(await readCorrections(root)).filter(old => !facts.some(item => item.same(old))), ...facts.map(item => item.fact)]);
  return { told, ...await refresh(project, id, { summary: `DeNest understood: ${told.map(item => item.understood).join('; ')}.`, requestIds: request ? [request] : [], step: 'fix' }) };
}
export async function correct(project, { map, request = null, ...item }) {
  const { told: [told], ...result } = await correctAll(project, { map, items: [item], request });
  return { ...told, ...result };
}

export async function listCorrections(root) {
  const { graph } = await readProject(root), name = id => graph.units.get(id)?.qname ?? String(id).split('::').at(-1);
  return (await readCorrections(root)).map(fact => ({ ...fact, text: `${fact.place.replace(/^this\./, 'self.')} in ${name(fact.in)}: ${fact.runs.map(run => (run.key ? run.key + ' → ' : '') + name(run.unit)).join(', ')}${fact.by ? `, decided by ${fact.by}` : ''}`, stale: graph.stale.includes(fact.id) }));
}
export async function forgetCorrection(project, id, fact, requestId = null) {
  const items = await readCorrections(project.root);
  if (!items.some(item => item.id === fact)) fail(`There is no correction ${fact}`, 404);
  await saveCorrections(project.root, items.filter(item => item.id !== fact));
  return refresh(project, id, { summary: 'DeNest forgot a correction and read the code again.', requestIds: requestId ? [requestId] : [] });
}
