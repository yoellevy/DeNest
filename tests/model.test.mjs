import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModel, normalizeGraph, wrapText, noteHeight, MAX_ZOOM, MIN_ZOOM } from '../src/canvas/model.js';
import { danglingPointers, validateGraph } from '../src/canvas/graph.js';
import { SEED } from './fixtures/seed.js';

const fresh = () => createModel(structuredClone(SEED['graphs/v1']));
const g = (m) => m.getState().graph;

test('normalizeGraph fills defaults and lays out missing positions', () => {
  const n = normalizeGraph({ id: 'v1', nodes: [{ id: 'n1', label: 'A' }], notes: [{ id: 'p1', text: 't', pointers: [{ kind: 'node', target: 'n1' }] }] });
  assert.deepEqual([n.edges, n.groups, n.subgraphs], [[], [], {}]);
  assert.ok(Number.isFinite(n.nodes[0].x));
  assert.equal(n.notes[0].level, 'root');
  assert.equal(n.notes[0].pointers[0].level, 'root');
  assert.equal(n.notes[0].status, 'open');
});

test('addNode uses the next free id, selects it and marks dirty', () => {
  const m = fresh();
  const r = m.dispatch({ type: 'addNode', x: 10, y: 20, label: 'Embed' });
  assert.equal(r.id, 'n4');
  assert.deepEqual(m.getState().selection, ['n4']);
  assert.equal(g(m).nodes.at(-1).label, 'Embed');
  assert.equal(m.getState().dirty, true);
});

test('undo and redo restore graph states', () => {
  const m = fresh();
  m.dispatch({ type: 'addNode', x: 0, y: 0 });
  assert.equal(g(m).nodes.length, 4);
  assert.equal(m.undo(), true);
  assert.equal(g(m).nodes.length, 3);
  assert.equal(m.redo(), true);
  assert.equal(g(m).nodes.length, 4);
  m.undo();
  m.dispatch({ type: 'addNote', x: 0, y: 0 });
  assert.equal(m.canRedo(), false, 'a new edit clears redo');
});

test('updateNode rejects empty labels and ignores id/child', () => {
  const m = fresh();
  assert.match(m.dispatch({ type: 'updateNode', id: 'n1', patch: { label: ' ' } }).error, /empty/);
  m.dispatch({ type: 'updateNode', id: 'n1', patch: { label: 'Read', id: 'zz', child: 'sub:zz' } });
  const n1 = g(m).nodes[0];
  assert.deepEqual([n1.id, n1.label, n1.child], ['n1', 'Read', undefined]);
});

test('a failed command changes nothing and adds no history', () => {
  const m = fresh();
  const before = g(m);
  assert.ok(m.dispatch({ type: 'addEdge', from: 'n1', to: 'n1' }).error);
  assert.equal(g(m), before);
  assert.equal(m.canUndo(), false);
});

test('moveItems moves nodes and notes together in one undo step', () => {
  const m = fresh();
  m.dispatch({ type: 'moveItems', ids: ['n1', 'p1'], dx: 5, dy: -5 });
  assert.deepEqual([g(m).nodes[0].x, g(m).nodes[0].y], [65, 75]);
  assert.deepEqual([g(m).notes[0].x, g(m).notes[0].y], [305, 235]);
  m.undo();
  assert.equal(g(m).nodes[0].x, 60);
});

test('deleteItems removes a node, its edges, its subgraph, and keeps dangling pointers', () => {
  const m = fresh();
  m.dispatch({ type: 'ensureSubgraph', nodeId: 'n2' });
  m.dispatch({ type: 'deleteItems', ids: ['n2'] });
  assert.ok(!g(m).nodes.some((n) => n.id === 'n2'));
  assert.deepEqual(g(m).edges, []);
  assert.deepEqual(g(m).subgraphs, {});
  assert.deepEqual(danglingPointers(g(m)), [{ noteId: 'p1', index: 0 }]);
  assert.equal(validateGraph(g(m)).ok, true);
});

test('duplicateNodes copies without edges or child', () => {
  const m = fresh();
  m.dispatch({ type: 'ensureSubgraph', nodeId: 'n1' });
  const r = m.dispatch({ type: 'duplicateNodes', ids: ['n1'] });
  const copy = g(m).nodes.find((n) => n.id === r.select[0]);
  assert.deepEqual([copy.label, copy.x, copy.child], ['Load', 90, undefined]);
});

test('addEdge validates endpoints and duplicates', () => {
  const m = fresh();
  assert.equal(m.dispatch({ type: 'addEdge', from: 'n1', to: 'n3' }).id, 'e3');
  assert.match(m.dispatch({ type: 'addEdge', from: 'n1', to: 'n3' }).error, /already exists/);
  assert.match(m.dispatch({ type: 'addEdge', from: 'n1', to: 'nope' }).error, /no node nope/);
});

test('rerouteEdge moves one end and refuses loops', () => {
  const m = fresh();
  m.dispatch({ type: 'rerouteEdge', id: 'e1', end: 'to', target: 'n3' });
  assert.deepEqual([g(m).edges[0].from, g(m).edges[0].to], ['n1', 'n3']);
  assert.match(m.dispatch({ type: 'rerouteEdge', id: 'e1', end: 'to', target: 'n1' }).error, /itself/);
});

test('groups: add, rename, member cleanup on delete', () => {
  const m = fresh();
  const { id } = m.dispatch({ type: 'addGroup', members: ['n1', 'n2'] });
  m.dispatch({ type: 'updateGroup', id, patch: { label: 'Prep' } });
  m.dispatch({ type: 'deleteItems', ids: ['n1'] });
  assert.deepEqual(g(m).groups[0], { id: 'g1', label: 'Prep', members: ['n2'] });
  assert.match(m.dispatch({ type: 'addGroup', members: [] }).error, /at least one/);
});

test('notes and pointers', () => {
  const m = fresh();
  const { id } = m.dispatch({ type: 'addNote', x: 1, y: 2, text: 'split this' });
  assert.equal(id, 'p2');
  m.dispatch({ type: 'addPointer', noteId: id, kind: 'edge', target: 'e1' });
  m.dispatch({ type: 'addPointer', noteId: id, kind: 'node', target: 'n3' });
  assert.match(m.dispatch({ type: 'addPointer', noteId: id, kind: 'node', target: 'n3' }).error, /already/);
  assert.match(m.dispatch({ type: 'addPointer', noteId: id, kind: 'group', target: 'g9' }).error, /no group g9/);
  m.dispatch({ type: 'removePointer', noteId: id, index: 0 });
  assert.deepEqual(g(m).notes[1].pointers, [{ kind: 'node', target: 'n3', level: 'root' }]);
  m.dispatch({ type: 'updateNote', id, patch: { status: 'resolved', text: 'done' } });
  assert.deepEqual([g(m).notes[1].status, g(m).notes[1].text], ['resolved', 'done']);
});

test('levels: ensureSubgraph, enterLevel, edits land in the current level', () => {
  const m = fresh();
  m.dispatch({ type: 'ensureSubgraph', nodeId: 'n2' });
  assert.equal(m.enterLevel('sub:n2'), true);
  m.dispatch({ type: 'addNode', x: 0, y: 0, label: 'Inner' });
  assert.equal(g(m).subgraphs['sub:n2'].nodes[0].label, 'Inner');
  assert.equal(m.enterLevel('sub:missing'), false);
  m.undo();
  m.undo();
  assert.equal(m.getState().view.level, 'root', 'undoing the subgraph falls back to root');
});

test('viewport: clamp, zoomAt keeps the point under the cursor, fit', () => {
  const m = fresh();
  m.setViewport({ zoom: 99, panX: 0, panY: 0 });
  assert.equal(m.getState().view.zoom, MAX_ZOOM);
  m.setViewport({ zoom: 1, panX: 0, panY: 0 });
  m.zoomAt(100, 100, 2);
  const v = m.getState().view;
  assert.deepEqual([v.zoom, v.panX, v.panY], [2, -100, -100]);
  m.fitView(800, 600);
  const f = m.getState().view;
  assert.ok(f.zoom >= MIN_ZOOM && f.zoom <= 1);
  assert.equal(m.canUndo(), false, 'viewport changes are not undoable');
});

test('fitView on an empty level resets the viewport', () => {
  const m = createModel({ id: 'v1' });
  m.fitView(800, 600);
  assert.deepEqual(m.getState().view, { level: 'root', zoom: 1, panX: 0, panY: 0 });
});

test('load resets history and dirty; markClean clears dirty', () => {
  const m = fresh();
  m.dispatch({ type: 'addNode', x: 0, y: 0 });
  m.load(structuredClone(SEED['graphs/v1']));
  assert.deepEqual([m.canUndo(), m.getState().dirty], [false, false]);
  m.dispatch({ type: 'addNode', x: 0, y: 0 });
  m.markClean();
  assert.equal(m.getState().dirty, false);
});

test('subscribers hear every change', () => {
  const m = fresh();
  let calls = 0;
  const off = m.subscribe(() => calls++);
  m.dispatch({ type: 'addNode', x: 0, y: 0 });
  m.select([]);
  off();
  m.undo();
  assert.equal(calls, 2);
});

test('wrapText and noteHeight', () => {
  assert.deepEqual(wrapText('one two three four five six seven', 10), ['one two', 'three four', 'five six', 'seven']);
  assert.equal(wrapText('a\nb').length, 2);
  assert.equal(noteHeight({ text: 'x' }), 46);
});

test('relayout re-arranges the current level in one undo step', () => {
  const m = fresh();
  for (const id of ['n1', 'n2', 'n3']) m.dispatch({ type: 'updateNode', id, patch: { x: 0, y: 0 } });
  m.dispatch({ type: 'addGroup', members: ['n2', 'n3'] });
  m.dispatch({ type: 'relayout' });
  const ys = g(m).nodes.map((n) => n.y);
  assert.ok(new Set(g(m).nodes.map((n) => `${n.x},${n.y}`)).size === 3, 'blocks no longer stacked');
  assert.ok(ys[1] > ys[0], 'grouped blocks sit in their own band below the free ones');
  m.undo();
  assert.deepEqual(g(m).nodes.map((n) => [n.x, n.y]), [[0, 0], [0, 0], [0, 0]]);
});

test('ungroup preserves blocks and connections and supports undo', () => {
  const m = fresh();
  const result = m.dispatch({type:'addGroup',members:['n1','n2']});
  const before = structuredClone(g(m));
  m.dispatch({type:'ungroup',ids:['n1']});
  assert.ok(!g(m).groups.some(x=>x.id===result.id));
  assert.deepEqual(g(m).nodes,before.nodes);
  assert.deepEqual(g(m).edges,before.edges);
  m.undo();
  assert.deepEqual(g(m),before);
  m.dispatch({type:'ungroup',ids:[result.id]});
  assert.ok(!g(m).groups.some(x=>x.id===result.id));
});
