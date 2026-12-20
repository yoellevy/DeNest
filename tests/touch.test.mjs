import {test} from 'node:test';
import assert from 'node:assert/strict';
import {touchViewport} from '../src/canvas/touch.js';

test('pinch tracks the initial world midpoint while panning',()=>{
  const start={zoom:1,distance:100,worldX:50,worldY:80};
  assert.deepEqual(touchViewport(start,[{x:50,y:180},{x:250,y:180}],{left:10,top:20}),{zoom:2,panX:40,panY:0});
});
test('clamped zoom still preserves the midpoint, including coincident fingers',()=>{
  const start={zoom:2,distance:100,worldX:50,worldY:80};
  const v=touchViewport(start,[{x:0,y:100},{x:1000,y:100}],{left:0,top:0});
  assert.equal(v.zoom,3);assert.equal((500-v.panX)/v.zoom,50);
  const small=touchViewport(start,[{x:50,y:50},{x:50,y:50}],{left:0,top:0});
  assert.equal(small.zoom,.2);assert.ok(Number.isFinite(small.panX));
});
