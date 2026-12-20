// One flow in two branches, as one map: what is only in the current code is added, what is only in the other branch is
// deleted, and a step in both is modified when its code differs. Both flows are drawn from code as any map is.
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { currentBranch, resolveRef, withCommit } from '../read/branch.mjs';
import { boundedRead } from '../read/scanner.mjs';
import { carryEdits, crosses } from './carry.mjs';
import { arrangeLevel, layoutLogic } from './layout.mjs';
import { chooseEntry, flowMap } from './select.mjs';
import { correctionsFile, forgetProject, readProject } from './index.mjs';
import { applyNames, fail, levels } from './maps.mjs';

// The lines of a function, without differences in spaces at the end and line breaks.
function sources(root) {
  const files = new Map();
  return async unit => {
    if (!files.has(unit.path)) files.set(unit.path, (await boundedRead(root, unit.path).catch(() => '')).split(/\r?\n/).map(line => line.trimEnd()));
    return files.get(unit.path).slice(unit.start - 1, unit.end);
  };
}
// Lines added and taken away, by the longest common run of lines; for very long functions, by which lines each holds.
export function lineChanges(before, after) {
  let a = before, b = after;
  while (a.length && b.length && a[0] === b[0]) { a = a.slice(1); b = b.slice(1); }
  while (a.length && b.length && a.at(-1) === b.at(-1)) { a = a.slice(0, -1); b = b.slice(0, -1); }
  let same = 0;
  if (a.length * b.length <= 4_000_000) {
    let row = new Uint32Array(b.length + 1);
    for (const line of a) { const next = new Uint32Array(b.length + 1); for (let j = 1; j <= b.length; j++) next[j] = line === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]); row = next; }
    same = row[b.length];
  } else { const counts = new Map(); for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1); for (const line of b) if (counts.get(line)) { counts.set(line, counts.get(line) - 1); same++; } }
  return { plus: b.length - same, minus: a.length - same };
}

const isCode = unit => unit.kind !== 'class' && unit.kind !== 'module';
async function differences(now, then) {
  const added = [], deleted = [], modified = new Map(), read = [sources(now.root), sources(then.root)];
  for (const unit of now.graph.units.values()) {
    if (!isCode(unit)) continue;
    const other = then.graph.units.get(unit.id);
    if (!other) { added.push(unit); continue; }
    const [a, b] = [await read[1](other), await read[0](unit)];
    if (a.length !== b.length || a.some((line, i) => line !== b[i])) modified.set(unit.id, lineChanges(a, b));
  }
  for (const unit of then.graph.units.values()) if (isCode(unit) && !now.graph.units.has(unit.id)) deleted.push(unit);
  // A function with the same name or the same code somewhere else was moved or renamed, not deleted and added.
  const moved = new Map(), body = async (side, unit) => (await read[side](unit)).slice(1).join('\n').trim();
  for (const unit of [...added]) {
    const bodyNow = await body(0, unit);
    let twin = deleted.filter(other => other.qname === unit.qname);
    if (twin.length !== 1) { twin = []; if (bodyNow.length > 40) for (const other of deleted) if (await body(1, other) === bodyNow) twin.push(other); }
    if (twin.length !== 1) continue;
    moved.set(unit.id, twin[0]);
    added.splice(added.indexOf(unit), 1); deleted.splice(deleted.indexOf(twin[0]), 1);
    modified.set(unit.id, { ...lineChanges(await read[1](twin[0]), await read[0](unit)), was: twin[0] });
  }
  return { added, deleted, modified, moved };
}
function reach(graph, start) {
  const seen = new Set([start]), queue = [start];
  while (queue.length && seen.size < 3000) for (const edge of graph.edges.get(queue.shift()) ?? []) if (!seen.has(edge.to)) { seen.add(edge.to); queue.push(edge.to); }
  return seen;
}

// Two levels as one. Either may be missing: then all of the other is added or deleted.
function merger(now, then, changes, baseName) {
  const ids = { n: 0, e: 0, g: 0 }, next = letter => letter + ++ids[letter], subgraphs = {}, where = { now: new Map(), then: new Map() }, links = [];
  const changedIds = new Set([...changes.added.map(unit => unit.id), ...changes.modified.keys()]), goneIds = new Set([...changes.deleted.map(unit => unit.id), ...[...changes.modified.values()].map(c => c.was?.id).filter(Boolean)]);
  const deep = new Map(), changedInside = (side, unit) => {
    const key = side + unit;
    if (!deep.has(key)) deep.set(key, [...reach((side === 'now' ? now : then).graph, unit)].some(id => id !== unit && (side === 'now' ? changedIds : goneIds).has(id)));
    return deep.get(key);
  };
  const keyOf = n => n.key ?? `${n.kind}:${n.portal ?? ''}:${n.label}`, logic = level => level?.layers?.logic ?? null;
  const words = n => new Set(String(n.key ?? '').replace(/^input:/, '').split(','));
  const clean = n => { const { engine, room, expandable, child, x, y, w, h, link, ins, outs, ...rest } = n; return rest; };
  function merge(levelNow, levelThen, graphs, levelKey) {
    const a = logic(levelNow), b = logic(levelThen), nodes = [], edges = [], groups = [], pairs = [], left = [...(b?.nodes ?? [])];
    const take = test => { const i = left.findIndex(test); return i < 0 ? null : left.splice(i, 1)[0]; };
    for (const n of a?.nodes ?? []) pairs.push([n, take(o => keyOf(o) === keyOf(n)) ?? (n.room && changes.moved.has(n.room) ? take(o => o.room === changes.moved.get(n.room).id) : null)]);
    // Inputs are grouped by name: one more or one less is the same block, changed.
    for (const pair of pairs) if (!pair[1] && pair[0].kind === 'input') pair[1] = take(o => o.kind === 'input' && [...words(o)].some(name => words(pair[0]).has(name)));
    const idNow = new Map(), idThen = new Map();
    for (const [n, o] of [...pairs, ...left.map(o => [null, o])]) {
      const id = next('n'), made = { ...clean(n ?? o), id };
      if (n) { idNow.set(n.id, id); where.now.set(n.id, id); } if (o) { idThen.set(o.id, id); where.then.set(o.id, id); }
      if (n?.link ?? o?.link) links.push([made, n ? 'now' : 'then', (n ?? o).link]);
      const change = n?.room && changes.modified.get(n.room), notes = [];
      if (!o) made.diff = 'added';
      else if (!n) { made.diff = 'deleted'; if (made.ref) made.ref = `${baseName}:${made.ref}`; }
      else {
        if (change) notes.push(change.was ? (change.was.path !== n.room.split('::')[0] ? `moved from ${change.was.path}` : `was ${change.was.qname}`) : '', change.plus || change.minus ? `+${change.plus} −${change.minus} lines` : '');
        if ((n.when ?? '') !== (o.when ?? '')) notes.push(`runs ${n.when ?? 'always'}; before: ${o.when ?? 'always'}`);
        if (n.kind === 'input' && keyOf(n) !== keyOf(o)) { const gone = [...words(o)].filter(name => !words(n).has(name)), came = [...words(n)].filter(name => !words(o).has(name)); notes.push([came.length ? '+ ' + came.join(', ') : '', gone.length ? '− ' + gone.join(', ') : ''].filter(Boolean).join(' ')); }
        if (notes.some(Boolean)) made.diff = 'modified';
      }
      const inside = [n?.child && graphs.now?.subgraphs?.[n.child], o?.child && graphs.then?.subgraphs?.[o.child]];
      if (logic(inside[0]) || logic(inside[1])) {
        made.child = 'sub:' + id;
        const inner = merge(logic(inside[0]) ? inside[0] : null, logic(inside[1]) ? inside[1] : null, graphs, made.child);
        if (n && o && !made.diff && inner.differs) made.diff = 'inside';
      }
      if (n && o && !made.diff && n.room && changedInside('now', n.room)) made.diff = 'inside';
      if (notes.some(Boolean)) made.diffNote = notes.filter(Boolean).join('; ');
      nodes.push(made);
    }
    const edgeKey = e => `${e.from}>${e.to}:${e.label ?? ''}:${e.kind ?? ''}`, shift = (e, map) => { const { points, id, ...rest } = e; return { ...rest, from: map.get(e.from), to: map.get(e.to) }; };
    const was = new Map((b?.edges ?? []).map(e => shift(e, idThen)).map(e => [edgeKey(e), e]));
    for (const e of (a?.edges ?? []).map(item => shift(item, idNow))) { const same = was.delete(edgeKey(e)); edges.push({ ...e, id: next('e'), ...(same ? {} : { diff: 'added' }) }); }
    for (const e of was.values()) edges.push({ ...e, id: next('e'), diff: 'deleted' });
    const groupKey = g => g.key ?? `${g.kind}:${g.label}`, framesThen = new Map((b?.groups ?? []).map(g => [groupKey(g), g]));
    const frame = (g, members, diff) => { const { x, y, w, h, folded, ...rest } = g; return { ...rest, id: next('g'), members: [...new Set(members)], ...(diff ? { diff } : {}) }; };
    for (const g of a?.groups ?? []) { const o = framesThen.get(groupKey(g)); framesThen.delete(groupKey(g)); groups.push(frame(g, [...g.members.map(m => idNow.get(m)), ...(o?.members ?? []).map(m => idThen.get(m)).filter(m => nodes.find(n => n.id === m)?.diff === 'deleted')], o ? null : 'added')); }
    for (const o of framesThen.values()) groups.push(frame(o, o.members.map(m => idThen.get(m)), 'deleted'));
    // Frames stay inside or around each other: a deleted frame that no longer fits goes, then deleted steps leave.
    for (const g of groups.filter(item => item.diff === 'deleted')) if (groups.some(o => o !== g && crosses(o.members, g.members))) groups.splice(groups.indexOf(g), 1);
    for (const g of groups) for (const o of groups) if (g !== o && crosses(g.members, o.members)) for (const item of [g, o]) item.members = item.members.filter(m => nodes.find(n => n.id === m)?.diff !== 'deleted');
    for (const n of nodes) { n.ins = [...new Set(edges.filter(e => e.to === n.id).map(e => e.label))]; n.outs = [...new Set(edges.filter(e => e.from === n.id).map(e => e.label))]; }
    const level = { nodes: [], edges: [], groups: [], layers: { logic: { nodes, edges, groups: groups.filter(g => g.members.length) } } };
    if (levelKey !== 'root') subgraphs[levelKey] = level;
    return { level, differs: nodes.some(n => n.diff) || edges.some(e => e.diff) };
  }
  return (graphNow, graphThen) => {
    const { level } = merge(graphNow, graphThen, { now: graphNow, then: graphThen }, 'root');
    for (const [node, side, link] of links) {
      const target = where[side].get(link.node), key = target && (Object.entries(subgraphs).find(([, l]) => l.layers.logic.nodes.some(n => n.id === target))?.[0] ?? 'root');
      if (target) node.link = { node: target, level: key }; else { delete node.portal; node.kind = 'input'; }
    }
    return { ...level, subgraphs, defaultLayer: 'logic' };
  };
}

// base: the other branch. head: a branch to use in place of the current files. intent or entry: the flow; without
// either, the one that reaches the most changes. from: a map whose names are used.
export async function compareGraph(root, base, { head = null, intent = '', entry = null, from = null, names = {} } = {}) {
  const other = resolveRef(root, base), mine = head ? resolveRef(root, head) : null, branch = mine ? { name: mine.name } : currentBranch(root);
  const work = async (here, there) => {
    for (const folder of [here, there]) if (folder !== root) { await mkdir(dirname(correctionsFile(folder)), { recursive: true }); await copyFile(correctionsFile(root), correctionsFile(folder)).catch(() => {}); }
    const read = async folder => ({ root: folder, graph: (await readProject(folder)).graph }), now = await read(here), then = await read(there);
    try {
      if (!now.graph.units.size && !then.graph.units.size) fail('There is no code in either branch that DeNest can compare. It compares Python, JavaScript and TypeScript');
      const changes = await differences(now, then), total = changes.added.length + changes.deleted.length + changes.modified.size;
      const changed = new Set([...changes.added.map(unit => unit.id), ...changes.modified.keys()]);
      let start = entry;
      if (!start && intent.trim()) start = (chooseEntry(now.graph, intent) ?? chooseEntry(then.graph, intent))?.id ?? fail('No function matches this request. Name a function, file or route');
      if (!start) {
        let best = null;
        const test = path => /(^|\/)(tests?|__tests__|spec)\//.test(path) || /\.(test|spec)\./.test(path);
        for (const unit of now.graph.units.values()) {
          if (!isCode(unit) || test(unit.path) || (now.graph.incoming.get(unit.id)?.length && !changed.has(unit.id))) continue;
          const seen = reach(now.graph, unit.id), hits = [...seen].filter(id => changed.has(id)).length;
          if (hits && (!best || hits > best.hits || (hits === best.hits && seen.size < best.size))) best = { id: unit.id, hits, size: seen.size };
        }
        start = best?.id ?? changes.deleted.find(unit => !test(unit.path))?.id ?? null;
      }
      if (!start) return { same: true, branch, other, total };
      const before = changes.moved.get(start)?.id ?? start, draw = (side, id) => side.graph.units.has(id) ? applyNames(flowMap(side.graph, id, { intent }).graph, names) : null;
      const a = draw(now, start), b = draw(then, before);
      if (!a && !b) fail('That flow starts at a function that is in neither branch');
      if (![a, b].some(g => g?.layers?.logic)) fail('That function has no steps to compare. Name one that calls other code');
      const graph = merger(now, then, changes, other.name)(a, b), unit = now.graph.units.get(start) ?? then.graph.units.get(before);
      if (from) {
        const old = structuredClone(from);
        for (const level of levels(old)) { const logic = level.layers?.logic; if (!logic) continue; logic.groups = logic.groups.filter(g => g.by !== 'user' && g.by !== 'agent'); for (const n of logic.nodes) { delete n.moved; delete n.style; delete n.blockNotes; } for (const g of logic.groups) { delete g.folded; delete g.style; delete g.removed; } }
        old.notes = [];
        carryEdits(old, graph);
        if (old.words) graph.words = old.words;
        applyNames(graph);
      }
      for (const level of levels(graph)) for (const n of level.layers?.logic?.nodes ?? []) if (n.side && n.diff) delete n.side;
      for (const level of levels(graph)) if (level.layers?.logic?.nodes.some(n => n.side)) await arrangeLevel(level.layers.logic);
      await layoutLogic(graph);
      const shown = levels(graph).flatMap(level => level.layers?.logic?.nodes ?? []), count = kind => shown.filter(n => n.diff === kind).length;
      const here_ = new Set([...reach(now.graph, start), ...reach(then.graph, before)]), elsewhere = [...changes.added.map(u => ['added', u]), ...changes.deleted.map(u => ['deleted', u]), ...[...changes.modified.keys()].map(id => ['modified', now.graph.units.get(id)])].filter(([, u]) => !here_.has(u.id));
      graph.notes = elsewhere.length ? [{ id: 'denest-gaps', level: 'root', x: 0, y: -170, width: 420, status: 'open', pointers: [], brief: `${elsewhere.length} change${elsewhere.length > 1 ? 's' : ''} outside this flow`,
        text: elsewhere.slice(0, 14).map(([kind, u]) => `${kind}: ${u.qname} (${u.path})`).join(' · ') + (elsewhere.length > 14 ? ` · and ${elsewhere.length - 14} more` : '') }] : [];
      const compare = { base: other.name, baseCommit: other.commit.slice(0, 8), head: branch.name + (branch.unsaved ? ' (with uncommitted changes)' : ''), added: count('added'), deleted: count('deleted'), modified: count('modified'), inside: count('inside'), elsewhere: elsewhere.length };
      // The function the flow belongs to can change without any step changing.
      const own = changes.modified.get(start);
      if (own) Object.assign(compare, { self: unit.qname, selfLines: `+${own.plus} −${own.minus} lines` });
      graph.engine = { mode: 'compare', entry: start, intent: intent.slice(0, 500), factsVersion: null, compare: { ...compare, asked: { base, ...(head ? { head } : {}) } } };
      return { graph, compare, unit, elsewhere: elsewhere.map(([kind, u]) => `${kind} ${u.qname} (${u.path}:${u.start})`) };
    } finally { for (const folder of [here, there]) if (folder !== root) forgetProject(folder); }
  };
  return withCommit(root, other.commit, there => mine ? withCommit(root, mine.commit, here => work(here, there)) : work(root, there));
}
