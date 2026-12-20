import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultLayout,validLayout,moveLayout} from '../src/canvas/layout.js';
test('join, reorder and split preserve each workspace view exactly once',()=>{
 const original=defaultLayout();
 const joined=moveLayout(original,['projects'],'center');
 assert.ok(validLayout(joined));assert.deepEqual(joined.first.tabs,['canvas','projects']);
 const reordered=moveLayout(joined,['projects'],'center','center','canvas');
 assert.deepEqual(reordered.first.tabs,['projects','canvas']);
 const split=moveLayout(reordered,['projects'],'right','bottom');
 assert.ok(validLayout(split));assert.equal(split.second.axis,'y');
 assert.deepEqual(original,defaultLayout());
});
test('whole panels move without duplication and invalid saved layouts are rejected',()=>{
 const joined=moveLayout(defaultLayout(),['projects'],'center');
 const moved=moveLayout(joined,['canvas','projects'],'right','left');
 assert.ok(validLayout(moved));
 assert.equal(validLayout({type:'tabs',id:'x',tabs:['canvas','canvas','projects'],active:'canvas'}),false);
 assert.equal(validLayout({...defaultLayout(),ratio:NaN}),false);
 assert.throws(()=>moveLayout(defaultLayout(),['unknown'],'left'));
 assert.throws(()=>moveLayout(defaultLayout(),['canvas'],'missing'));
});
