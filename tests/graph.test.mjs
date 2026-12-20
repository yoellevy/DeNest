import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOT, emptyGraph, allIds, nextId, levelPath, validateGraph, danglingPointers,
  diffGraphs, layoutGraph, rebase, findItem, buildBrief,
} from '../src/canvas/graph.js';
import { SEED } from './fixtures/seed.js';

const v1 = () => structuredClone(SEED['graphs/v1']);

test('seed graph is valid with no warnings', () => {
  assert.deepEqual(validateGraph(v1()), { ok: true, errors: [], warnings: [] });
});

test('emptyGraph is valid', () => {
  assert.equal(validateGraph(emptyGraph('v7')).ok, true);
});

test('validate reports duplicate ids across levels and notes', () => {
  const g = v1();
  g.notes[0].id = 'n1';
  const r = validateGraph(g);
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /duplicate id n1/);
});

test('validate reports edges to unknown nodes and self loops', () => {
  const g = v1();
  g.edges.push({ id: 'e9', from: 'n1', to: 'nX' }, { id: 'e10', from: 'n2', to: 'n2' });
  const errors = validateGraph(g).errors.join('\n');
  assert.match(errors, /edge e9: to "nX" is not a node in root/);
  assert.match(errors, /edge e10: self-loop/);
});

test('validate requires child = sub:<id> and an existing subgraph, and flags orphans', () => {
  const g = v1();
  g.nodes[0].child = 'sub:other';
  g.subgraphs['sub:ghost'] = { nodes: [], edges: [], groups: [] };
  const errors = validateGraph(g).errors.join('\n');
  assert.match(errors, /node n1: child must be "sub:n1"/);
  assert.match(errors, /orphan subgraph sub:ghost/);
});

test('validate checks labels, numbers and group members', () => {
  const g = v1();
  g.nodes[0].label = '  ';
  g.nodes[1].x = 'left';
  g.groups.push({ id: 'g1', label: 'G', members: ['n1', 'nope'] });
  const errors = validateGraph(g).errors.join('\n');
  assert.match(errors, /node n1: label must be a non-empty string/);
  assert.match(errors, /node n2: x must be a number/);
  assert.match(errors, /group g1: member "nope" is not a node in root/);
});

test('dangling pointers are warnings, not errors', () => {
  const g = v1();
  g.notes[0].pointers.push({ kind: 'edge', target: 'e99', level: ROOT });
  const r = validateGraph(g);
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /dangling target e99/);
  assert.deepEqual(danglingPointers(g), [{ noteId: 'p1', index: 1 }]);
});

test('allIds and nextId', () => {
  const ids = allIds(v1());
  assert.ok(['n1', 'n2', 'n3', 'e1', 'e2', 'p1'].every((i) => ids.has(i)));
  assert.equal(nextId('n', ids), 'n4');
  assert.equal(nextId('g', ids), 'g1');
});

test('levelPath walks up through owning nodes', () => {
  const g = v1();
  g.nodes[1].child = 'sub:n2';
  g.subgraphs['sub:n2'] = { nodes: [{ id: 'n4', label: 'Inner', child: 'sub:n4' }], edges: [], groups: [] };
  g.subgraphs['sub:n4'] = { nodes: [], edges: [], groups: [] };
  assert.deepEqual(levelPath(g, 'sub:n4'), ['root', 'sub:n2', 'sub:n4']);
  assert.deepEqual(levelPath(g, ROOT), ['root']);
  assert.equal(findItem(g, 'sub:n2', 'node', 'n4').label, 'Inner');
});

test('diff ignores positions and status, reports added/removed/changed', () => {
  const a = v1();
  const b = v1();
  b.nodes[0].x = 999;
  b.nodes[1].label = 'Clean+';
  b.nodes.push({ id: 'n4', label: 'Embed' });
  b.edges = b.edges.filter((e) => e.id !== 'e2');
  const d = diffGraphs(a, b);
  assert.deepEqual(d.added, [{ id: 'n4', kind: 'node', level: 'root' }]);
  assert.deepEqual(d.removed, [{ id: 'e2', kind: 'edge', level: 'root' }]);
  assert.deepEqual(d.changed, [{ id: 'n2', kind: 'node', level: 'root' }]);
});

test('diff sees nested subgraph changes', () => {
  const a = v1();
  a.nodes[1].child = 'sub:n2';
  a.subgraphs['sub:n2'] = { nodes: [{ id: 'n5', label: 'A' }], edges: [], groups: [] };
  const b = structuredClone(a);
  b.subgraphs['sub:n2'].nodes[0].label = 'B';
  assert.deepEqual(diffGraphs(a, b).changed, [{ id: 'n5', kind: 'node', level: 'sub:n2' }]);
});

test('layout fills only missing positions, by flow depth', () => {
  const g = { ...emptyGraph(), nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C', x: 5, y: 6 }],
    edges: [{ id: 'e1', from: 'a', to: 'b' }] };
  const out = layoutGraph(g);
  const [a, b, c] = out.nodes;
  assert.ok(b.x > a.x, 'downstream node is to the right');
  assert.deepEqual([c.x, c.y], [5, 6]);
});

test('layout survives cycles', () => {
  const g = { ...emptyGraph(), nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'a' }] };
  const out = layoutGraph(g);
  assert.ok(out.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
});

test('rebase keeps both sides when they touch different items', () => {
  const base = v1();
  const draft = v1();
  draft.nodes.push({ id: 'n4', label: 'Mine', x: 0, y: 0 });
  const theirs = v1();
  theirs.id = 'v2';
  theirs.nodes[2].label = 'Train (claude)';
  const { graph, clashes } = rebase(base, draft, theirs);
  assert.deepEqual(clashes, []);
  assert.equal(graph.id, 'v2');
  assert.equal(graph.nodes.find((n) => n.id === 'n3').label, 'Train (claude)');
  assert.ok(graph.nodes.some((n) => n.id === 'n4'));
});

test('rebase: Claude wins a clash and it is reported', () => {
  const base = v1();
  const draft = v1();
  draft.nodes[1].label = 'mine';
  const theirs = v1();
  theirs.nodes[1].label = 'theirs';
  const { graph, clashes } = rebase(base, draft, theirs);
  assert.equal(graph.nodes[1].label, 'theirs');
  assert.deepEqual(clashes, [{ id: 'n2', reason: 'both changed' }]);
});

test('rebase drops draft edges whose block Claude deleted', () => {
  const base = v1();
  const draft = v1();
  draft.edges.push({ id: 'e3', from: 'n1', to: 'n3', label: '' });
  const theirs = v1();
  theirs.nodes = theirs.nodes.filter((n) => n.id !== 'n3');
  theirs.edges = theirs.edges.filter((e) => e.to !== 'n3');
  const { graph, clashes } = rebase(base, draft, theirs);
  assert.ok(!graph.edges.some((e) => e.id === 'e3'));
  assert.deepEqual(clashes, [{ id: 'e3', reason: 'its block was deleted' }]);
  assert.equal(validateGraph(graph).ok, true);
});

test('layout gives each group its own band so group boxes do not overlap', () => {
  const g = {
    ...emptyGraph(),
    nodes: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id.toUpperCase() })),
    edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'c' }, { id: 'e3', from: 'a', to: 'd' }, { id: 'e4', from: 'd', to: 'e' }],
    groups: [{ id: 'g1', label: 'G1', members: ['b', 'c'] }, { id: 'g2', label: 'G2', members: ['d', 'e'] }],
  };
  const pos = Object.fromEntries(layoutGraph(g).nodes.map((n) => [n.id, n]));
  // Same box geometry the page draws: 30 above the top block, 16 below a 56-high block.
  const box = (ids) => ({ top: Math.min(...ids.map((i) => pos[i].y)) - 30, bottom: Math.max(...ids.map((i) => pos[i].y)) + 72 });
  const b1 = box(['b', 'c']);
  const b2 = box(['d', 'e']);
  assert.ok(b1.bottom <= b2.top || b2.bottom <= b1.top, 'group boxes overlap');
  for (const b of [b1, b2]) assert.ok(pos.a.y + 56 <= b.top || pos.a.y >= b.bottom, 'ungrouped block inside a group box');
  assert.ok(pos.c.x > pos.b.x && pos.e.x > pos.d.x, 'flow order kept inside a band');
});

test('buildBrief lists changes with labels and open notes with resolved targets and files', () => {
  const base = v1();
  const next = v1();
  next.nodes[1].label = 'Clean+';
  next.nodes.push({ id: 'n4', label: 'Cache', ref: 'src/cache.py:1', x: 0, y: 0 });
  next.edges = next.edges.filter((e) => e.id !== 'e2');
  next.notes.push({ id: 'p2', text: 'done', status: 'resolved', level: 'root', pointers: [] });
  const b = buildBrief(base, next);
  assert.deepEqual(b.added.map((x) => [x.id, x.label]), [['n4', 'Cache']]);
  assert.deepEqual(b.removed.map((x) => [x.id, x.label]), [['e2', 'n2→n3']]);
  assert.deepEqual(b.changed.map((x) => [x.id, x.label]), [['n2', 'Clean+']]);
  assert.deepEqual(b.notes, [{ id: 'p1', text: 'cache this step', targets: [{ kind: 'node', id: 'n2', level: 'root', label: 'Clean+', ref: 'src/clean.py:1', missing: false }] }]);
  assert.deepEqual(b.files.sort(), ['src/cache.py:1', 'src/clean.py:1']);
});

test('buildBrief without a base reports no changes, only notes', () => {
  const b = buildBrief(null, v1());
  assert.deepEqual([b.added, b.removed, b.changed], [[], [], []]);
  assert.equal(b.notes.length, 1);
});
