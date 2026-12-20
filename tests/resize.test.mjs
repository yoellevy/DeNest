import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createModel,nodeWidth,nodeHeight,noteWidth,noteHeight,hasGraphChanges} from '../src/canvas/model.js';
import {layoutLevel} from '../src/canvas/graph.js';
import {SEED} from './fixtures/seed.js';

test('resize preserves old defaults and is validated and undoable',()=>{
  const model=createModel(structuredClone(SEED['graphs/v1']));
  const node=()=>model.getState().graph.nodes[0];
  assert.equal(nodeWidth(node()),160);assert.equal(nodeHeight(node()),56);
  assert.deepEqual(model.dispatch({type:'resizeItem',id:'n1',width:280,height:100}),{});
  assert.equal(nodeWidth(node()),280);assert.equal(nodeHeight(node()),100);
  model.undo();assert.equal(nodeWidth(node()),160);model.redo();assert.equal(nodeWidth(node()),280);
  const before=model.getState().graph;
  assert.ok(model.dispatch({type:'resizeItem',id:'n1',width:NaN,height:100}).error);
  assert.equal(model.getState().graph,before);
  assert.ok(model.dispatch({type:'resizeItem',id:'e1',width:280,height:100}).error);
});

test('resized notes and Tidy respect dimensions',()=>{
  const model=createModel(structuredClone(SEED['graphs/v1']));
  model.dispatch({type:'resizeItem',id:'p1',width:320,height:150});
  const note=model.getState().graph.notes[0];assert.equal(noteWidth(note),320);assert.equal(noteHeight(note),150);
  const layout=layoutLevel({nodes:[{id:'a',width:500,height:200},{id:'b',width:160,height:56}],edges:[{id:'e',from:'a',to:'b'}],groups:[]});
  assert.ok(layout.nodes[1].x>=layout.nodes[0].x+500+60);
});

test('real changes include arrangement and notes but exclude viewport and undone edits',()=>{
  const base=structuredClone(SEED['graphs/v1']),model=createModel(base);
  const changed=()=>hasGraphChanges(model.getState().graph,base);
  assert.equal(changed(),false);model.setViewport({zoom:2,panX:100,panY:200});model.select(['n1']);assert.equal(changed(),false);
  model.dispatch({type:'moveItems',ids:['n1'],dx:10,dy:0});assert.equal(changed(),true);model.undo();assert.equal(changed(),false);
  model.dispatch({type:'resizeItem',id:'n1',width:160,height:56});assert.equal(changed(),false);
  model.dispatch({type:'addBlockNote',nodeId:'n1',text:'Needs checking'});assert.equal(changed(),true);
});
