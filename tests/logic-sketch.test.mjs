import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from '../src/canvas/model.js';
import { buildBrief, rebase, validateGraph } from '../src/canvas/graph.js';

// A small map as the engine saves it: a Logic layer at the top, one Logic-only inner level.
function logicMap() {
  const node = (id, label, x, extra = {}) => ({ id, label, kind: 'step', x, y: 0, w: 210, h: 60, ins: [], outs: [], ...extra });
  return {
    id: 'v1', nodes: [{ id: 'c1', label: 'main', x: 0, y: 0 }], edges: [], groups: [], notes: [],
    layers: { logic: { laidOut: true, groups: [],
      nodes: [node('n1', 'load', 0, { outs: ['batch'], ref: 'train.py:10' }), node('n2', 'model', 300, { ins: ['batch'], outs: ['pred'], child: 'sub:n2' }), node('n3', 'loss', 600, { ins: ['pred'] })],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'data', label: 'batch', names: ['batch'] }, { id: 'e2', from: 'n2', to: 'n3', kind: 'data', label: 'pred', names: ['pred'] }] } },
    subgraphs: { 'sub:n2': { nodes: [], edges: [], groups: [], logicOnly: true, layers: { logic: { laidOut: true, nodes: [node('n4', 'layer', 0)], edges: [], groups: [] } } } },
  };
}

test('sketching in Logic: your blocks and arrows, DeNest blocks marked to remove, renames, notes, groups', () => {
  const m = createModel(logicMap());
  const added = m.dispatch({ type: 'addLayerNode', layer: 'logic', x: 300, y: 200, label: 'Extra loss' });
  assert.ok(added.id && !added.error);
  assert.ok(!m.dispatch({ type: 'addLayerEdge', layer: 'logic', from: 'n2', to: added.id, label: 'features' }).error);
  assert.equal(m.dispatch({ type: 'addLayerEdge', layer: 'logic', from: 'n2', to: 'n2' }).error, 'cannot connect a block to itself');
  m.dispatch({ type: 'updateLayerNode', layer: 'logic', id: added.id, patch: { desc: 'Push features apart' } });
  m.dispatch({ type: 'updateLayerNode', layer: 'logic', id: 'n3', patch: { label: 'Main loss' } });
  m.dispatch({ type: 'deleteLayerItems', layer: 'logic', ids: ['e1'] });
  m.dispatch({ type: 'addBlockNote', nodeId: 'n2', text: 'Try a smaller model' });
  assert.ok(!m.dispatch({ type: 'addLayerGroup', layer: 'logic', members: ['n2', added.id], label: 'Model part' }).error);
  m.dispatch({ type: 'moveLayerNodes', layer: 'logic', ids: ['n1'], dx: 0, dy: 80 });
  const g = m.getState().graph, logic = g.layers.logic;
  assert.equal(logic.nodes.find(n => n.id === 'n3').renamedFrom, 'loss');
  assert.equal(logic.edges.find(e => e.id === 'e1').removed, true, "DeNest's arrow is marked, not deleted");
  assert.equal(logic.nodes.find(n => n.id === 'n1').y, 80);
  assert.ok(validateGraph(g).ok, validateGraph(g).errors?.join('; '));

  // Send carries the whole open sketch, even when nothing changed since the last version.
  const { sketch, blockNotes } = buildBrief(g, g);
  assert.deepEqual(sketch.added.map(a => [a.label, a.desc, a.takes.map(t => `${t.data} from ${t.from}`)]), [['Extra loss', 'Push features apart', ['features from model']]]);
  assert.deepEqual(sketch.removed.map(r => r.kind + ':' + r.label), ['arrow:load → model (batch)']);
  assert.deepEqual(sketch.renamed.map(r => `${r.from}→${r.to}`), ['loss→Main loss']);
  assert.equal(blockNotes[0].text, 'Try a smaller model');

  // Deleting your own block removes it and its arrows; keeping a marked one restores it.
  m.dispatch({ type: 'deleteLayerItems', layer: 'logic', ids: [added.id] });
  m.dispatch({ type: 'restoreLayerItems', layer: 'logic', ids: ['e1'] });
  const after = m.getState().graph.layers.logic;
  assert.ok(!after.nodes.some(n => n.id === added.id) && !after.edges.some(e => e.by === 'user'));
  assert.equal(after.edges.find(e => e.id === 'e1').removed, undefined);
});

test('a draft merge keeps Logic layers, Logic-only levels, your sketch and the server\'s newer names', () => {
  const base = logicMap();
  const theirs = structuredClone(base); theirs.id = 'v2';
  theirs.layers.logic.nodes.find(n => n.id === 'n2').label = 'Run the model';
  const m = createModel(structuredClone(base));
  const added = m.dispatch({ type: 'addLayerNode', layer: 'logic', x: 0, y: 300, label: 'Augment' });
  m.dispatch({ type: 'moveLayerNodes', layer: 'logic', ids: ['n2'], dx: 0, dy: 50 });
  const { graph, clashes } = rebase(base, m.getState().graph, theirs);
  const n2 = graph.layers.logic.nodes.find(n => n.id === 'n2');
  assert.equal(n2.label, 'Run the model', "the server's name arrives");
  assert.equal(n2.y, 50, 'your move stays');
  assert.ok(graph.layers.logic.nodes.some(n => n.id === added.id), 'your sketch stays');
  assert.ok(graph.subgraphs['sub:n2']?.logicOnly && graph.subgraphs['sub:n2'].layers.logic.nodes.length === 1, 'the Logic-only level stays');
  assert.deepEqual(clashes, []);
  assert.ok(validateGraph({ ...graph, id: 'v3' }).ok);
});
