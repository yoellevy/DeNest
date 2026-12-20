import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { startServer } from '../src/server/server.mjs';
import { buildPage, exportPage } from '../src/server/page.mjs';
import { SEED } from './fixtures/seed.js';
import { createSync } from '../src/canvas/sync.js';
import { createModel } from '../src/canvas/model.js';
import { emptyGraph } from '../src/canvas/graph.js';

const close = server => new Promise(done => { server.close(done); server.closeAllConnections(); });
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'denest-server-'));
  let instance = await startServer({ root });
  t.after(async () => { await close(instance.server); rmSync(root, { recursive: true, force: true }); });
  const request = (body, headers = {}, query = '') => fetch(instance.url + '/api/state' + query, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${instance.token}`, 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { root, get instance() { return instance; }, request, async restart() { await close(instance.server); instance = await startServer({ root }); } };
}
const seed = { revision: 0, operations: Object.entries(SEED).map(([path, data]) => ({ op: 'create', path, data })) };

test('only this computer with the token gets in; writes are checked, atomic and kept over a restart', async t => {
  const f = await fixture(t);
  assert.equal(f.instance.server.address().address, '127.0.0.1');
  assert.equal((await f.request(null, { Authorization: '' })).status, 401);
  assert.equal((await f.request(null, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await f.request({ operations: [{ op: 'create', path: 'chat/big', data: { text: 'x'.repeat(8_100_000) } }] })).status, 413);
  assert.equal((await f.request(seed)).status, 200);
  assert.equal((await f.request(seed)).status, 409);
  const invalid = await f.request({ revision: 1, operations: [{ op: 'create', path: 'chat/never', data: { text: 'rollback' } }, { op: 'create', path: 'graphs/v2', data: { id: 'v2', nodes: [{ id: 'n1' }, { id: 'n1' }] } }] });
  assert.equal(invalid.status, 400);
  assert.equal((await (await f.request()).json()).docs['chat/never'], undefined);
  for (const path of ['../x', 'drafts/main', '__proto__', 'pipelines/../meta/main']) assert.equal((await f.request({ operations: [{ op: 'set', path, data: {} }] })).status, 400, path);
  assert.equal((await f.request({ operations: [{ op: 'set', path: 'graphs/v1', data: SEED['graphs/v1'] }] })).status, 409);
  const { url, token } = f.instance;
  await f.restart();
  await f.request().catch(() => {}); // fetch drops its connection to the old server
  assert.deepEqual([f.instance.url, f.instance.token], [url, token], 'an open page carries on after a restart');
  const restored = await (await f.request()).json();
  assert.equal(restored.revision, 1);
  assert.deepEqual(Object.keys(restored.docs).sort(), Object.keys(SEED).sort());
});

test('a poll that has the current revision gets a few bytes (the canvas stayed on Loading without this)', async t => {
  const f = await fixture(t);
  await f.request(seed);
  assert.deepEqual(await (await f.request(null, {}, '?since=1')).json(), { unchanged: true, revision: 1 });
  assert.ok((await (await f.request(null, {}, '?since=0')).json()).docs);
});

test('one server per project; a lock left by a crash is taken over', async t => {
  const f = await fixture(t), lock = join(f.root, '.denest', 'server.lock');
  await assert.rejects(startServer({ root: f.root }), /already running/);
  await close(f.instance.server);
  assert.ok(!existsSync(lock));
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const pid of [gone, process.ppid]) { // a process that ended, and another program that got the same number
    writeFileSync(lock, String(pid));
    const again = await startServer({ root: f.root });
    assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
    await close(again.server);
  }
  await f.restart();
});

test('the page is complete on its own and loads nothing from elsewhere', () => {
  const page = buildPage();
  assert.doesNotMatch(page, /^\s*(import|export)\s/m);
  assert.doesNotMatch(page, /(src|href)="https?:|denest\.ai|\/api\/projects|Claude(?!Session|\()/);
});

test('an exported map holds this map only, connects to nothing and cannot be broken out of', async () => {
  const graph = { ...structuredClone(SEED['graphs/v1']), id: 'v3' };
  graph.layers = { logic: { nodes: [{ id: 'd1', label: 'Read', quote: 'OWNWORDS' }], edges: [], groups: [] } };
  graph.nodes[0].label = '</script><script>alert(1)</script>\u2028';
  const page = exportPage('My <map>', graph);
  assert.ok(!page.includes('OWNWORDS'), 'words of the file stay out');
  assert.ok(!page.includes('alert(1)</script>') && !page.includes('fetch('));
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
  const context = vm.createContext({ window: {}, structuredClone, queueMicrotask });
  vm.runInContext(/<body><script>([\s\S]*?)<\/script>/.exec(page)[1], context);
  const sync = createSync({ claude: context.window.claude, model: createModel(emptyGraph()), pipelineId: 'map', storage: { get: () => null, set() {}, remove() {} } });
  assert.equal(await (await context.window.claude.use('user')).isOwner(), false);
  assert.equal((await (await context.window.claude.use('db')).doc('pipelines/map/graphs/v1').get()).data().nodes[0].label, graph.nodes[0].label);
  sync.stop();
});

test('real browser adapter sends edits, takes a redraw and reverts', async t => {
  const f = await fixture(t);
  await f.request(seed);
  let poll;
  const session = f.instance;
  const context = vm.createContext({ window: {}, location: { hash: '#' + session.token }, fetch: (path, opts) => fetch(session.url + path, opts), structuredClone, queueMicrotask, crypto: globalThis.crypto, setInterval: fn => { poll = fn; }, setTimeout, Blob, URL });
  vm.runInContext(readFileSync(new URL('../src/server/browser.js', import.meta.url), 'utf8'), context);
  const model = createModel(emptyGraph());
  const sync = createSync({ claude: context.window.claude, model, storage: { get: () => null, set() {}, remove() {} } });
  await sync.start();
  assert.equal(sync.state.mode, 'live');
  assert.equal(sync.state.pingMode, 'manual');
  model.dispatch({type:'updateNode',id:'n1',patch:{label:'Load revised'}});
  assert.equal(await sync.send(), 'v2');
  let state = await (await f.request()).json();
  assert.equal(state.docs['graphs/v2'].nodes[0].label, 'Load revised');
  const event = Object.entries(state.docs).find(([p,v]) => p.startsWith('events/') && v.type === 'send');
  assert.ok(event);
  const v3 = {...state.docs['graphs/v2'],id:'v3',parent:'v2',author:'claude'};
  await f.request({revision:state.revision,operations:[{op:'create',path:'graphs/v3',data:v3},{op:'update',path:'meta/main',data:{currentVersion:'v3',status:'waiting_user'}},{op:'update',path:event[0],data:{handled:true}}]});
  await poll();
  assert.equal(sync.state.loaded,'v3');
  assert.equal(await sync.revert('v1'),'v4');
  assert.equal(sync.state.loaded,'v4');
});

test('browser reconnects without a new revision and preserves unrelated write errors',async t=>{
  const f=await fixture(t);await f.request(seed);let poll,interrupted=false;
  const session=f.instance;
  const context=vm.createContext({window:{},location:{hash:'#'+session.token},fetch:(path,opts)=>interrupted?Promise.reject(new TypeError('offline')):fetch(session.url+path,opts),structuredClone,queueMicrotask,crypto:globalThis.crypto,setInterval:fn=>{poll=fn;},setTimeout,Blob,URL});
  vm.runInContext(readFileSync(new URL('../src/server/browser.js',import.meta.url),'utf8'),context);
  const sync=createSync({claude:context.window.claude,model:createModel(emptyGraph()),storage:{get:()=>null,set(){},remove(){}}});await sync.start();
  sync.state.error='Existing write failure';interrupted=true;await poll();
  assert.match(sync.state.connectionError,/reconnecting/);assert.equal(sync.state.error,'Existing write failure');
  interrupted=false;await poll();
  assert.equal(sync.state.connectionError,null);assert.equal(sync.state.error,'Existing write failure');assert.equal(sync.state.loaded,'v1');
});

test('a stale response during recovery cannot roll state back',async()=>{
  let poll,mode='latest';const stale=structuredClone(SEED);stale['meta/main'].title='Stale title';
  const context=vm.createContext({window:{},location:{hash:'#token'},fetch:async()=>{
    if(mode==='down')throw new TypeError('offline');
    return new Response(JSON.stringify({revision:mode==='stale'?1:2,docs:mode==='stale'?stale:SEED}),{headers:{'Content-Type':'application/json'}});
  },structuredClone,queueMicrotask,crypto:globalThis.crypto,setInterval:fn=>{poll=fn;},setTimeout,Blob,URL});
  vm.runInContext(readFileSync(new URL('../src/server/browser.js',import.meta.url),'utf8'),context);
  const sync=createSync({claude:context.window.claude,model:createModel(emptyGraph()),storage:{get:()=>null,set(){},remove(){}}});await sync.start();
  mode='down';await poll();mode='stale';await poll();assert.equal(sync.state.meta.title,SEED['meta/main'].title);assert.ok(sync.state.connectionError);
  mode='latest';await poll();assert.equal(sync.state.connectionError,null);sync.stop();
});
