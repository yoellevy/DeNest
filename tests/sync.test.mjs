import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSync, versionNumber } from '../src/canvas/sync.js';
import { createModel } from '../src/canvas/model.js';
import { emptyGraph } from '../src/canvas/graph.js';
import { createFakeClaude } from './fixtures/fake-claude.js';
import { SEED } from './fixtures/seed.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 4; i++) await tick(); };
const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), remove: (k) => m.delete(k), m };
};
async function setup({ storage = memStorage(), ...opts } = {}) {
  const fake = createFakeClaude({ seed: structuredClone(SEED), ...opts });
  const model = createModel(emptyGraph('draft'));
  const sync = createSync({ claude: fake.claude, model, storage, now: () => 1000 });
  await sync.start();
  await settle();
  return { fake, model, sync, storage };
}
const claudeVersion = (id, edit) => {
  const g = { ...structuredClone(SEED['graphs/v1']), id, parent: 'v1', author: 'claude' };
  edit?.(g);
  return g;
};

test('versionNumber', () => {
  assert.deepEqual([versionNumber('v12'), versionNumber('draft'), versionNumber(undefined)], [12, 0, 0]);
});

test('start loads the current version into the model', async () => {
  const { model, sync } = await setup();
  assert.deepEqual([sync.state.mode, sync.state.loaded, sync.state.pingMode], ['live', 'v1', 'room']);
  assert.equal(model.getState().graph.nodes.length, 3);
  assert.equal(model.getState().dirty, false);
});

test('send pings first, then writes the version, an event and meta', async () => {
  const { fake, model, sync } = await setup();
  model.dispatch({ type: 'addNode', x: 0, y: 0 });
  assert.equal(await sync.send(), 'v2');
  assert.deepEqual(fake.log.pings.map((p) => [p.data.event, p.data.version, p.data.kind, p.opts.deliver]), [['send', 'v2', 'pipeline-canvas', 'send']]);
  assert.deepEqual([fake.read('graphs/v2').author, fake.read('graphs/v2').parent, fake.read('graphs/v2').nodes.length], ['user', 'v1', 4]);
  const events = [...fake.docs.keys()].filter((k) => k.startsWith('events/')).map((k) => { const { brief, ...rest } = fake.read(k); return rest; });
  assert.deepEqual(events, [{ type: 'send', version: 'v2', at: 1000, handled: false }]);
  assert.deepEqual([fake.read('meta/main').status, fake.read('meta/main').currentVersion], ['claude_working', 'v2']);
  assert.equal(model.getState().dirty, false);
});

test('second send while one is in flight or Claude is working does nothing', async () => {
  const { fake, sync } = await setup();
  const first = sync.send();
  assert.equal(sync.send(), null);
  await first;
  await settle();
  assert.equal(sync.send(), null);
  assert.equal(fake.log.pings.length, 1);
  assert.equal(fake.read('graphs/v3'), undefined);
});

test('a new Claude version loads when there is no draft', async () => {
  const { fake, model, sync } = await setup();
  fake.write('graphs/v2', claudeVersion('v2', (g) => g.nodes.push({ id: 'n9', label: 'Cache', x: 300, y: 300 })));
  fake.write('meta/main', { ...fake.read('meta/main'), currentVersion: 'v2' });
  await settle();
  assert.equal(sync.state.loaded, 'v2');
  assert.ok(model.getState().graph.nodes.some((n) => n.id === 'n9'));
  assert.equal(model.getState().dirty, false);
});

test('a Claude version arriving over a draft is rebased and clashes are reported', async () => {
  const { fake, model, sync } = await setup();
  model.dispatch({ type: 'updateNode', id: 'n2', patch: { label: 'mine' } });
  model.dispatch({ type: 'addNode', x: 0, y: 300, label: 'Mine' });
  fake.write('graphs/v2', claudeVersion('v2', (g) => { g.nodes[1].label = 'theirs'; }));
  fake.write('meta/main', { ...fake.read('meta/main'), currentVersion: 'v2' });
  await settle();
  const g = model.getState().graph;
  assert.equal(g.nodes.find((n) => n.id === 'n2').label, 'theirs');
  assert.ok(g.nodes.some((n) => n.label === 'Mine'));
  assert.deepEqual(sync.state.clashes.map((c) => c.id), ['n2']);
  assert.equal(model.getState().dirty, true);
});

test('offline: no db → offline mode, editing still works, send is a no-op', async () => {
  const { model, sync } = await setup({ db: false });
  assert.equal(sync.state.mode, 'offline');
  assert.ok(!model.dispatch({ type: 'addNode', x: 0, y: 0 }).error);
  assert.equal(sync.send(), null);
});

test('readonly: non-owner sees the version but cannot send', async () => {
  const { model, sync } = await setup({ owner: false });
  assert.equal(sync.state.mode, 'readonly');
  assert.equal(model.getState().graph.nodes.length, 3);
  assert.equal(sync.send(), null);
});

test('manual ping mode when neither room nor comments can reach Claude', async () => {
  const { fake, sync } = await setup({ room: 'no_session' });
  assert.equal(sync.state.pingMode, 'manual');
  assert.equal(await sync.send(), 'v2');
  assert.equal(fake.log.pings.length, 0);
});

test('comment ping mode', async () => {
  const { fake, sync } = await setup({ room: 'off', comments: 'available' });
  assert.equal(sync.state.pingMode, 'comment');
  await sync.send();
  await settle();
  assert.match(fake.log.comments[0].text, /^\[pipeline-canvas\] pipeline=main send v2$/);
});

test('draft is saved to storage and restored on start', async () => {
  const storage = memStorage();
  const first = await setup({ storage });
  first.model.dispatch({ type: 'addNode', x: 0, y: 0, label: 'Unsent' });
  await new Promise((r) => setTimeout(r, 450));
  const second = await setup({ storage });
  assert.ok(second.model.getState().graph.nodes.some((n) => n.label === 'Unsent'));
  assert.equal(second.model.getState().dirty, true);
});

test('chat writes a message and an event and pings', async () => {
  const { fake, sync } = await setup();
  await sync.postChat('  hello  ');
  const msgs = [...fake.docs.keys()].filter((k) => k.startsWith('chat/')).map((k) => fake.read(k));
  assert.deepEqual(msgs, [{ role: 'user', text: 'hello', at: 1000 }]);
  assert.equal(fake.log.pings[0].data.event, 'chat');
  assert.equal(sync.postChat('   '), null);
});

test('approve pings, records an event and marks meta approved', async () => {
  const { fake, sync } = await setup();
  await sync.approve();
  assert.equal(fake.log.pings[0].data.event, 'approve');
  assert.equal(fake.read('meta/main').status, 'approved');
});

test('revert writes a new version copied from an old one and loads it', async () => {
  const { fake, model, sync } = await setup();
  fake.write('graphs/v2', claudeVersion('v2', (g) => { g.nodes.pop(); }));
  fake.write('meta/main', { ...fake.read('meta/main'), currentVersion: 'v2' });
  await settle();
  assert.equal(model.getState().graph.nodes.length, 2);
  assert.equal(await sync.revert('v1'), 'v3');
  await settle();
  assert.deepEqual([fake.read('graphs/v3').revertedFrom, fake.read('meta/main').currentVersion], ['v1', 'v3']);
  assert.equal(model.getState().graph.nodes.length, 3);
});

test('exportFile goes through downloads', async () => {
  const { fake, sync } = await setup();
  assert.equal(sync.canExport(), true);
  await sync.exportFile('p.json', '{}');
  assert.deepEqual(fake.log.downloads, [{ filename: 'p.json', data: '{}' }]);
});

test('review: a stored draft on an older base is rebased, not dropped', async () => {
  const storage = memStorage();
  const draftGraph = structuredClone(SEED['graphs/v1']);
  draftGraph.nodes.push({ id: 'n7', label: 'Kept', x: 0, y: 300 });
  storage.set('vpc-draft:', JSON.stringify({ base: 'v1', graph: draftGraph }));
  const seed = structuredClone(SEED);
  seed['graphs/v2'] = claudeVersion('v2', (g) => { g.nodes[2].label = 'Train2'; });
  seed['meta/main'].currentVersion = 'v2';
  const fake = createFakeClaude({ seed });
  const model = createModel(emptyGraph('draft'));
  const sync = createSync({ claude: fake.claude, model, storage, now: () => 1000 });
  await sync.start();
  await settle();
  const g = model.getState().graph;
  assert.ok(g.nodes.some((n) => n.label === 'Kept'));
  assert.equal(g.nodes.find((n) => n.id === 'n3').label, 'Train2');
  assert.equal(model.getState().dirty, true);
});

test('review: edits made while a send is in flight stay dirty', async () => {
  const { model, sync } = await setup();
  const pending = sync.send();
  model.dispatch({ type: 'addNode', x: 0, y: 0, label: 'During send' });
  await pending;
  assert.equal(model.getState().dirty, true);
});

test('review: an editor who is not the owner is read-only (store rule is owner-only)', async () => {
  const { sync } = await setup({ owner: false, editor: true });
  assert.equal(sync.state.mode, 'readonly');
});

test('review: next version id never reuses the current version from meta', async () => {
  const { fake, sync } = await setup();
  fake.write('meta/main', { ...fake.read('meta/main'), currentVersion: 'v5' });
  await settle();
  assert.equal(sync.nextVersionId(), 'v6');
});

test('send stores a change brief in the event', async () => {
  const { fake, model, sync } = await setup();
  model.dispatch({ type: 'updateNode', id: 'n2', patch: { label: 'Clean+' } });
  await sync.send();
  const ev = [...fake.docs.keys()].filter((k) => k.startsWith('events/')).map((k) => fake.read(k))[0];
  assert.deepEqual(ev.brief.changed.map((x) => x.label), ['Clean+']);
  assert.equal(ev.brief.notes[0].targets[0].label, 'Clean+');
});

test('requestPlan pings, records a plan event and marks Claude working', async () => {
  const { fake, sync } = await setup();
  await sync.requestPlan();
  assert.equal(fake.log.pings[0].data.event, 'plan');
  const ev = [...fake.docs.keys()].filter((k) => k.startsWith('events/')).map((k) => fake.read(k));
  assert.deepEqual(ev.map((e) => [e.type, e.version]), [['plan', 'v1']]);
  assert.equal(fake.read('meta/main').status, 'claude_working');
  assert.equal(sync.requestPlan(), null, 'locked while Claude works');
});
