// From a request to a map, its blocks opened, edits sent, the code changed and the map drawn again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, readStore } from '../src/server/store.mjs';
import { locate, map as drawMap, readProject } from '../src/map/index.mjs';
import { chooseEntry } from '../src/map/select.mjs';
import { createMap, openInside, finishRequest, nameBlocks, correct, listCorrections, forgetCorrection, refresh, refineMap, createDraft, createComparison, closeMap } from '../src/map/project.mjs';
import { currentGraph, findNode, pendingRequests } from '../src/map/maps.mjs';
import { mapText, requestText } from '../src/text.mjs';
import { createModel } from '../src/canvas/model.js';
import { asksForCode, buildBrief, validateGraph } from '../src/canvas/graph.js';

const home = fileURLToPath(new URL('..', import.meta.url));
const leaf = name => `export function ${name}(x) {\n  let y = x;\n  y = y + 1;\n  y = y * 2;\n  return y;\n}\n`;
const shop = {
  'src/shop.mjs': `import { check, pack, send } from './steps.mjs';\nexport function checkout(order, fast) {\n  const checked = check(order);\n  const parcel = pack(checked);\n  const sent = send(parcel);\n  return sent;\n}\n`,
  'src/steps.mjs': `import { weigh, seal } from './box.mjs';\n${leaf('check')}export function pack(order) {\n  const weight = weigh(order);\n  const box = seal(weight);\n  return box;\n}\n${leaf('send')}`,
  'src/box.mjs': leaf('weigh') + leaf('seal'),
};
async function project(t, sources) {
  const root = await mkdtemp(join(tmpdir(), 'denest-map-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (path, text) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); };
  for (const [path, text] of Object.entries(sources)) await write(path, text);
  const store = openStore(root);
  return { root, store, write, docs: () => store.read().docs };
}
const steps = graph => graph.layers.logic.nodes.filter(n => !n.portal && !['input', 'result', 'store'].includes(n.kind));
const step = (graph, label) => steps(graph).find(n => n.label === label);
// What the canvas's Send does: a new version, an event with the brief, and the status.
function send(p, id, edit) {
  const base = `pipelines/${id}/`, before = currentGraph(p.docs(), id), model = createModel(before);
  edit(model);
  const version = 'v' + (Number(before.id.slice(1)) + 1), graph = { ...structuredClone(model.getState().graph), id: version, parent: before.id, author: 'user' };
  p.store.commit([{ op: 'set', path: base + 'graphs/' + version, data: graph }]);
  p.store.commit([{ op: 'set', path: base + 'events/ask' + version, data: { type: 'send', version, brief: buildBrief(before, graph), pipelineId: id, at: Date.now(), handled: false } }]);
  p.store.commit([{ op: 'update', path: base + 'meta/main', data: { currentVersion: version, status: 'claude_working' } }]);
  return 'ask' + version;
}

test('a map is drawn, its blocks open from the code, and a leaf says there is nothing to open', async t => {
  const p = await project(t, shop), { id } = await createMap(p, 'checkout');
  let graph = currentGraph(p.docs(), id);
  assert.ok(validateGraph(graph).ok);
  assert.deepEqual(steps(graph).map(n => n.label), ['check', 'pack', 'send']);
  assert.match(mapText(graph, 'root'), /pack .*@ src\/steps\.mjs:\d+ \| in: checked ← check \| out: parcel → send/);
  await assert.rejects(openInside(p, id, step(graph, 'check').id), /no steps to open/);
  const shallow = structuredClone(graph), pack = findNode(shallow, step(graph, 'pack').id);
  delete shallow.subgraphs[pack.child]; delete pack.child;
  for (const node of shallow.nodes) if (node.child && !shallow.subgraphs[node.child]) delete node.child;
  for (const layer of Object.values(shallow.layers)) for (const node of layer.nodes) if (node.child && !shallow.subgraphs[node.child]) delete node.child;
  p.store.commit([{ op: 'create', path: `pipelines/${id}/graphs/v9`, data: { ...shallow, id: 'v9' } }, { op: 'update', path: `pipelines/${id}/meta/main`, data: { currentVersion: 'v9' } }]);
  await openInside(p, id, pack.id);
  graph = currentGraph(p.docs(), id);
  assert.equal(graph.id, 'v10');
  assert.deepEqual(graph.subgraphs['sub:' + pack.id].layers.logic.nodes.filter(n => n.kind === 'step' || !n.kind).map(n => n.label).sort(), ['seal', 'weigh']);
});

test('the loop: a sketch is sent, the agent reads it, the code changes, and the map is drawn again with the edits kept', async t => {
  const p = await project(t, shop), { id } = await createMap(p, 'checkout'), graph = currentGraph(p.docs(), id);
  const from = step(graph, 'check').id, to = step(graph, 'pack').id, seal = step(graph, 'send').id;
  const request = send(p, id, model => {
    const made = model.dispatch({ type: 'addLayerNode', layer: 'logic', label: 'Add a gift card', x: 300, y: 300 });
    const added = model.getState().graph.layers.logic.nodes.find(n => n.by === 'user').id;
    assert.ok(!made?.error);
    model.dispatch({ type: 'addLayerEdge', layer: 'logic', from, to: added });
    model.dispatch({ type: 'updateLayerNode', layer: 'logic', id: seal, patch: { label: 'Ship it' } });
    model.dispatch({ type: 'addBlockNote', nodeId: to, text: 'Use less paper' });
  });
  assert.equal(p.docs()[`pipelines/${id}/meta/main`].status, 'claude_working');
  const [waiting] = pendingRequests(p.docs()), text = requestText(waiting, p.docs());
  assert.equal(waiting.id, request);
  assert.match(text, /add a step "Add a gift card" taking .* from check/); assert.match(text, /note on pack: Use less paper/); assert.match(text, /check \[n\d+\] → src\/steps\.mjs:2/); assert.ok(!text.includes('undefined'), text);

  // The hook tells the agent; it is silent where there is no map or nothing waits.
  const hook = cwd => spawnSync(process.execPath, [join(home, 'hooks', 'requests.mjs')], { input: JSON.stringify({ cwd }), encoding: 'utf8' });
  assert.equal(hook(p.root).stdout, '', 'not marked as a DeNest project');
  await writeFile(join(p.root, '.denest', 'local.json'), '{"format":1}');
  assert.match(JSON.parse(hook(join(p.root, 'src')).stdout).hookSpecificOutput.additionalContext, /Add a gift card/);

  await assert.rejects(finishRequest(p, request, 'Done.'), /code has not changed/, 'done before the edit is saved closes nothing');
  assert.equal(pendingRequests(p.docs()).length, 1);

  await p.write('src/shop.mjs', shop['src/shop.mjs'].replace('check, pack', 'check, gift, pack').replace('pack(checked)', 'pack(gift(checked))'));
  await p.write('src/steps.mjs', shop['src/steps.mjs'] + leaf('gift'));
  const done = await finishRequest(p, request, 'Added the gift card.');
  assert.ok(done.redrawn && done.changed);
  const next = currentGraph(p.docs(), id), meta = p.docs()[`pipelines/${id}/meta/main`];
  assert.deepEqual(steps(next).map(n => n.label).sort(), ['Ship it', 'check', 'gift', 'pack'].sort(), 'the sketch became code; the name given stays');
  assert.equal(step(next, 'pack').blockNotes[0].text, 'Use less paper');
  assert.deepEqual([meta.status, meta.statusText], ['waiting_user', 'Added the gift card.']);
  assert.equal(hook(p.root).stdout, '');
  await assert.rejects(finishRequest(p, request), /no open request/);
});

test('edits that only touch the map wait for nobody; a step marked to remove that is still in the code is said', async t => {
  const p = await project(t, shop), { id } = await createMap(p, 'checkout'), graph = currentGraph(p.docs(), id);
  send(p, id, model => model.dispatch({ type: 'updateLayerNode', layer: 'logic', id: step(graph, 'send').id, patch: { label: 'Ship it' } }));
  assert.equal(p.docs()[`pipelines/${id}/meta/main`].status, 'waiting_user');
  assert.deepEqual(pendingRequests(p.docs()), []);
  const request = send(p, id, model => model.dispatch({ type: 'deleteLayerItems', layer: 'logic', ids: [step(graph, 'pack').id] }));
  assert.match(requestText(pendingRequests(p.docs())[0], p.docs()), /remove the step pack/);
  assert.deepEqual((await finishRequest(p, request, 'Not needed', { unchanged: true })).stillThere, ['pack']);
});

test('a function whose inside holds no steps does not look like it opens', async t => {
  const p = await project(t, { 'a.mjs': `export function place(order) {\n  const good = check(order);\n  return price(good);\n}\nfunction check(order) {\n  const items = order.items.filter(item => item.quantity > 0);\n  if (!items.length) throw new Error('empty');\n  return { ...order, items };\n}\n${leaf('price')}` });
  const { id, graph } = await createMap(p, 'place'), open = graph => steps(graph).map(n => [n.label, !!n.child]);
  assert.deepEqual(open(graph), [['check', false], ['price', false]]);
  assert.deepEqual(open((await refresh(p, id)).graph), open(graph), 'nor after a redraw');
});

test('plain names from the agent stay on every map and redraw', async t => {
  const p = await project(t, shop), { id } = await createMap(p, 'checkout'), graph = currentGraph(p.docs(), id);
  await nameBlocks(p, id, [{ block: step(graph, 'pack').id, label: 'Pack the order' }]);
  assert.ok(step(currentGraph(p.docs(), id), 'Pack the order').ref.startsWith('src/steps.mjs:'));
  const second = await createMap(p, 'checkout');
  assert.ok(step(currentGraph(p.docs(), second.id), 'Pack the order'));
  await assert.rejects(nameBlocks(p, id, [{ block: graph.layers.logic.nodes.find(n => n.kind === 'input').id, label: 'x' }]), /does not stand for a function/);
});

test('the agent makes a map readable: names, frames and sections, while steps and arrows stay exact', async t => {
  const p = await project(t, { 'a.mjs': `export function place(order, gift) {\n  const good = check(order);\n  const priced = price(good);\n  let parcel = priced;\n  if (gift) {\n    const paper = wrap(priced);\n    parcel = ribbon(paper);\n  }\n  const sent = send(parcel);\n  return sent;\n}\n${['check', 'price', 'wrap', 'ribbon', 'send'].map(leaf).join('')}` });
  const { id, graph } = await createMap(p, 'place'), at = label => step(graph, label).id, path = graph.layers.logic.groups.find(g => g.kind === 'path');
  const facts = g => [g.layers.logic.nodes.map(n => [n.key, n.ref]), g.layers.logic.edges.map(e => [e.from, e.to, e.label, e.kind])];
  await refineMap(p, id, { title: 'Placing an order', blocks: { [at('send')]: { name: 'Ship the parcel', desc: 'Hands it to the courier.' }, [path.id]: { name: 'If it is a gift' } }, data: { priced: 'priced order' }, sections: [{ name: 'Prepare the order', desc: 'Check and price.', blocks: [at('check'), at('price')] }] });
  const next = currentGraph(p.docs(), id), section = next.layers.logic.groups.find(g => g.by === 'agent');
  assert.deepEqual(facts(next), facts(graph), 'no step or arrow changed');
  assert.deepEqual([section.label, section.folded, section.members], ['Prepare the order', true, [at('check'), at('price')]]);
  assert.equal(step(next, 'Ship the parcel').renamedFrom, 'send'); assert.equal(next.layers.logic.groups.find(g => g.id === path.id).label, 'If it is a gift');
  assert.equal(p.docs()['pipelines/' + id].title, 'Placing an order');
  assert.match(mapText(next, 'root'), /Ship the parcel = send @ a\.mjs/);
  const shown = next.layers.logic.nodes.filter(n => !section.members.includes(n.id)), box = { x: section.x, y: section.y + (section.h - 64) / 2, w: 230, h: 64 };
  for (const n of shown) assert.ok(n.x >= box.x + box.w || n.x + n.w <= box.x || n.y >= box.y + box.h || n.y + n.h <= box.y, n.label + ' is not under the section');
  // Opened on the canvas, the section has room.
  const model = createModel(next); model.dispatch({ type: 'updateLayerGroup', layer: 'logic', id: section.id, patch: { folded: false } });
  const open = model.getState().graph.layers.logic, frame = open.groups.find(g => g.id === section.id);
  for (const n of open.nodes.filter(item => !section.members.includes(item.id))) assert.ok(n.x >= frame.x + frame.w || n.x + n.w <= frame.x || n.y >= frame.y + frame.h || n.y + n.h <= frame.y, n.label + ' is not under the open section');
  for (const [wording, message] of [[{ blocks: { n999: { name: 'x' } } }, /not on this map/], [{ sections: [{ name: 'Mixed', blocks: [at('price'), at('wrap')] }] }, /would cut through "If it is a gift"/], [{ sections: [{ name: 'One', blocks: [at('send')] }] }, /at least two/], [{ arrows: [] }, /Unknown: arrows/], [{ data: { nothing: 'x' } }, /No arrow on this map carries "nothing"/]])
    await assert.rejects(refineMap(p, id, wording), message);
  // What the developer names wins, and all of it is there after the code changed.
  send(p, id, m => m.dispatch({ type: 'updateLayerNode', layer: 'logic', id: at('wrap'), patch: { label: 'My paper' } }));
  assert.deepEqual((await refineMap(p, id, { blocks: { [at('wrap')]: { name: 'Wrap' } } })).kept, ['My paper']);
  await p.write('a.mjs', (await readFile(join(p.root, 'a.mjs'), 'utf8')).replace('return sent;', 'return check(sent);'));
  const { graph: redrawn } = await refresh(p, id), labels = steps(redrawn).map(n => n.label);
  for (const label of ['My paper', 'Ship the parcel']) assert.ok(labels.includes(label), label);
  assert.deepEqual(redrawn.words, { priced: 'priced order' });
  assert.ok(redrawn.layers.logic.groups.some(g => g.by === 'agent' && g.folded && g.label === 'Prepare the order'));
});

test('a condition takes plain words, and a change that only touches the map is told apart from one for the agent', async t => {
  const p = await project(t, { 'a.mjs': `export function place(order, gift) {\n  let good = check(order);\n  if (gift) good = wrap(good);\n  return send(good);\n}\n${['check', 'wrap', 'send'].map(leaf).join('')}` });
  const { id, graph } = await createMap(p, 'place'), wrap = step(graph, 'wrap');
  assert.equal(wrap.when, 'if gift');
  await refineMap(p, id, { blocks: { [wrap.id]: { when: 'if it is a gift' } } });
  await assert.rejects(refineMap(p, id, { blocks: { [step(graph, 'send').id]: { when: 'x' } } }), /no condition to name/);
  assert.equal(step((await refresh(p, id)).graph, 'wrap').whenName, 'if it is a gift');
  const now = currentGraph(p.docs(), id), model = createModel(now), base = createModel(now).getState().graph;
  model.dispatch({ type: 'updateLayerNode', layer: 'logic', id: step(now, 'send').id, patch: { label: 'Ship' } });
  assert.equal(asksForCode(base, model.getState().graph), false);
  model.dispatch({ type: 'addBlockNote', nodeId: step(now, 'wrap').id, text: 'Use less paper' });
  assert.equal(asksForCode(base, model.getState().graph), true);
});

test('side details leave the flow and come back on a redraw; the ends of a flow never do', async t => {
  const p = await project(t, shop), { id, graph } = await createMap(p, 'checkout'), logic = graph.layers.logic, order = logic.nodes.find(n => n.kind === 'input');
  await refineMap(p, id, { side: [order.id] });
  const next = currentGraph(p.docs(), id).layers.logic, aside = next.nodes.find(n => n.side);
  assert.equal(aside.id, order.id);
  assert.ok(next.nodes.filter(n => !n.side).every(n => n.y + n.h < aside.y), 'it stands beneath the flow');
  assert.deepEqual(next.edges.map(e => e.label), logic.edges.map(e => e.label), 'nothing is taken away');
  assert.ok((await refresh(p, id)).graph.layers.logic.nodes.some(n => n.side));
  await assert.rejects(refineMap(p, id, { side: [logic.nodes.find(n => n.kind === 'result').id] }), /never a side detail/);
  await assert.rejects(refineMap(p, id, { side: logic.nodes.filter(n => n.kind !== 'result').map(n => n.id) }), /no step on the level/);
  await refineMap(p, id, { side: [] });
  assert.ok(!currentGraph(p.docs(), id).layers.logic.nodes.some(n => n.side));
});

test('a loop that is most of the flow is shown on the top level, not tucked into one block', async t => {
  const names = Array.from({ length: 12 }, (_, i) => 'stage' + String.fromCharCode(97 + i));
  const p = await project(t, { 'a.mjs': `export function runAll(items) {\n  const ready = prepare(items);\n  for (const item of ready) {\n    let x = item;\n${names.map(name => `    x = ${name}(x);\n`).join('')}  }\n  return finish(ready);\n}\n${['prepare', 'finish', ...names].map(leaf).join('')}` });
  const { graph } = await createMap(p, 'runAll');
  assert.equal(steps(graph).length, 14);
  assert.ok(graph.layers.logic.groups.some(g => g.kind === 'loop' && g.members.length === 12));
});

test('a long flow continues on a second row; nothing overlaps and every arrow still joins its blocks', async t => {
  const names = Array.from({ length: 10 }, (_, i) => 'stage' + String.fromCharCode(97 + i));
  const body = (pad, from) => names.map((name, i) => `${pad}const v${i + 1} = ${name}(${i ? 'v' + i : from});\n`).join('');
  const p = await project(t, { 'a.mjs': `export function longRun(item) {\n${body('  ', 'item')}  return v10;\n}\nexport function loopRun(items) {\n  const out = [];\n  for (const item of items) {\n${body('    ', 'item')}    out.push(v10);\n  }\n  return out;\n}\nexport function shortRun(x) {\n  const a = stagea(x);\n  return stageb(a);\n}\n${names.map(leaf).join('')}` });
  const apart = (a, b) => a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h;
  for (const name of ['longRun', 'loopRun']) {
    const { graph } = await createMap(p, name), { nodes, edges, groups, wrapped } = graph.layers.logic;
    assert.ok(wrapped, name); assert.ok(nodes.some(n => n.y > wrapped.y) && nodes.some(n => n.y < wrapped.y));
    nodes.forEach((a, i) => nodes.slice(i + 1).forEach(b => assert.ok(apart(a, b), `${a.label} and ${b.label}`)));
    for (const g of groups) for (const n of nodes) {
      const inside = n.x >= g.x && n.y >= g.y && n.x + n.w <= g.x + g.w && n.y + n.h <= g.y + g.h;
      assert.ok(g.members.includes(n.id) ? inside : apart(n, g), `${n.label} in ${g.label}`);
    }
    for (const e of edges.filter(item => item.points?.length)) {
      const a = nodes.find(n => n.id === e.from), b = nodes.find(n => n.id === e.to), [x1, y1] = e.points[0], [x2, y2] = e.points.at(-1);
      assert.ok(Math.abs(x1 - a.x - a.w) < 3 && y1 >= a.y && y1 <= a.y + a.h && Math.abs(x2 - b.x) < 3 && y2 >= b.y && y2 <= b.y + b.h, `${a.label} to ${b.label}`);
      for (let i = 1; i < e.points.length; i++) assert.ok(e.points[i][0] === e.points[i - 1][0] || e.points[i][1] === e.points[i - 1][1], 'lines stay straight');
    }
  }
  // With closed sections, the steps behind them keep their own arrows on either row.
  const { id, graph } = await createMap(p, 'loopRun'), at = label => step(graph, label).id;
  await refineMap(p, id, { sections: [{ name: 'Begin', blocks: [at('stagea'), at('stageb')] }, { name: 'End', blocks: [at('stagei'), at('stagej')] }] });
  const folded = currentGraph(p.docs(), id).layers.logic, of = label => folded.nodes.find(n => n.id === at(label));
  for (const [a, b] of [['stagea', 'stageb'], ['stagei', 'stagej']]) {
    const { points } = folded.edges.find(e => e.from === at(a) && e.to === at(b));
    assert.ok(Math.abs(points[0][0] - of(a).x - of(a).w) < 3 && Math.abs(points.at(-1)[0] - of(b).x) < 3 && points[0][1] >= of(a).y && points[0][1] <= of(a).y + of(a).h, a);
  }
  assert.ok(!(await createMap(p, 'shortRun')).graph.layers.logic.wrapped, 'a short flow keeps its one row');
});

test('a class named in the request starts at the method that runs it', async t => {
  const p = await project(t, { 'a.mjs': `export class RenderPipeline {\n  build() { return load(1); }\n  forward(x) { return draw(x); }\n  measure(x) { return draw(x); }\n}\nexport class RenderPreviewPipeline {\n  render(x) { draw(x); load(x); trim(x); fold(x); return draw(load(x)); }\n}\n${['draw', 'load', 'trim', 'fold'].map(leaf).join('')}` });
  const { graph } = await readProject(p.root), start = intent => chooseEntry(graph, intent).qname;
  assert.equal(start('RenderPipeline'), 'RenderPipeline.forward');
  assert.equal(start('how RenderPipeline renders'), 'RenderPipeline.forward');
  assert.equal(start('RenderPipeline measure'), 'RenderPipeline.measure');
});

test('a code reference written from a folder above or below the project is found', async t => {
  const p = await project(t, shop), { graph } = await readProject(p.root), pack = { unit: 'src/steps.mjs::pack' };
  const line = shop['src/steps.mjs'].split('\n').findIndex(text => text.includes('function pack')) + 2;
  for (const ref of [`src/steps.mjs:${line}`, `repo/src/steps.mjs:${line}`, `steps.mjs:${line}`, `./src/steps.mjs:${line}`, `src\\steps.mjs:${line}`]) assert.deepEqual(locate(graph, { ref }), pack, ref);
  assert.deepEqual(locate(graph, { label: 'pack' }), pack);
  assert.equal(locate(graph, { ref: 'other/nothing.py:3' }), null);
});

test('a folder without code says so', async t => {
  const p = await project(t, { 'notes.txt': 'x' });
  await assert.rejects(drawMap(p.root, 'anything'), /No code was found/);
});

const python = [['py', '-3'], ['python3'], ['python']].some(([cmd, ...args]) => spawnSync(cmd, [...args, '--version']).status === 0);
const models = {
  'app/heads.py': `class Fast:\n    def forward(self, x):\n        y = prepare(x)\n        return finish(y)\n\nclass Slow:\n    def forward(self, x):\n        y = prepare(x)\n        return finish(y)\n\ndef prepare(x):\n    a = x\n    a = a + 1\n    a = a * 2\n    return a\n\ndef finish(x):\n    b = x\n    b = b + 1\n    b = b * 2\n    return b\n\ndef choose(x, n):\n    c = prepare(x)\n    return finish(c)\n`,
  'app/plugins.py': `import importlib\n\ndef load(spec):\n    return getattr(importlib.import_module(spec.module), spec.name)\n`,
  'app/settings.py': `from app.heads import Fast, Slow, choose\n\nDEFAULTS = {\n    "fast": Fast,\n    "slow": Slow,\n    "query": choose,\n}\nSECRET = "CODEMARK"\n`,
  'app/model.py': `from app.plugins import load\n\nclass Model:\n    def __init__(self, cfg):\n        self.heads = load(cfg.heads)\n        self.query_selection = load(cfg.query)\n\n    def forward(self, x, n):\n        picked = self.query_selection(x, n)\n        out = []\n        for name, head in self.heads.items():\n            if name == "fast":\n                out.append(head(picked))\n            else:\n                out.append(head.forward(x))\n        return out\n`,
};
test('corrections: checked in the code, kept for later maps, refused when nothing like it exists, and forgotten', { skip: !python && 'Python 3 is not installed' }, async t => {
  const p = await project(t, models), { id } = await createMap(p, 'Model.forward'), now = () => steps(currentGraph(p.docs(), id));
  assert.deepEqual(now().map(n => n.label), ['self.query_selection', 'head', 'head.forward']);
  const block = now()[0].id, version = currentGraph(p.docs(), id).id;
  for (const [args, message] of [[{ runs: [{ code: 'Imaginary' }] }, /no class or function named Imaginary/], [{ runs: [{ code: 'choose' }], evidence: ['app/nothing.py:3'] }, /cannot read app\/nothing\.py/],
    [{ runs: [{ code: 'choose' }], evidence: ['../outside.py:3'] }, /cannot read/], [{ runs: [{ code: 'choose' }], evidence: ['app/settings.py:900'] }, /has only/], [{ runs: [{ code: 'Model.forward' }] }, /the function the call is in/]])
    await assert.rejects(correct(p, { map: id, block, ...args }), message);
  assert.equal(currentGraph(p.docs(), id).id, version, 'a refused correction changes nothing');
  const weak = await correct(p, { map: id, block, runs: [{ code: 'choose' }], evidence: ['app/settings.py:1', 'app/heads.py:23'] });
  assert.deepEqual([weak.checked, weak.unconfirmed], [false, ['choose']], 'an import and the definition prove nothing');
  const told = await correct(p, { map: id, block: now()[0].id, runs: [{ code: 'choose' }], evidence: ['app/settings.py:6'] });
  assert.ok(told.checked && told.changed);
  assert.deepEqual([now()[0].label, now()[0].ref, !!now()[0].child], ['choose', 'app/heads.py:23', true]);
  await correct(p, { map: id, inside: 'Model.forward', call: 'self.heads', runs: [{ code: 'Fast', key: 'fast' }, { code: 'app/heads.py:6', key: 'slow' }], by: 'cfg.heads', evidence: ['app/settings.py:3-7'], said: 'there are two heads' });
  assert.deepEqual(now().map(n => n.label), ['choose', 'Fast (fast)', 'Slow (slow)']);
  assert.equal(now()[1].told.from, 'developer');
  assert.equal(steps((await createMap(p, 'Model.forward')).graph)[1].label, 'Fast (fast)', 'a new map knows it too');
  const kept = await readFile(join(p.root, '.denest', 'corrections.json'), 'utf8');
  assert.ok(!kept.includes('CODEMARK') && !kept.includes('DEFAULTS'), 'names only, never the lines');
  const list = await listCorrections(p.root);
  assert.equal(list.length, 2, 'the newest replaces the one before it for the same call');
  await forgetCorrection(p, id, list.find(item => /query_selection/.test(item.text)).id);
  assert.equal(now()[0].label, 'self.query_selection');
  await p.write('app/heads.py', models['app/heads.py'].replaceAll('class Slow', 'class Other'));
  assert.ok((await listCorrections(p.root))[0].stale);
});

test('commands: map starts the local server, read and requests work without it, old DeNest files are left alone', { timeout: 60000 }, async t => {
  const p = await project(t, shop), run = (...args) => spawnSync(process.execPath, [join(home, 'bin', 'denest.mjs'), ...args, '--root', p.root], { encoding: 'utf8' });
  await writeFile(join(p.root, '.denest', 'workspace.json'), '{"id":"old"}');
  const made = run('map', 'checkout');
  try {
    assert.equal(made.status, 0, made.stderr);
    const link = /http:\/\/127\.0\.0\.1:\d+\/\?map=\w+#[0-9a-f]{64}/.exec(made.stdout)[0];
    assert.match(await (await fetch(link)).text(), /<title>DeNest<\/title>/);
  } finally { assert.match(run('stop').stdout, /Stopped/); }
  assert.match(run('read').stdout, /pack/); assert.match(run('requests').stdout, /Nothing is waiting/);
  assert.match(run('read', 'nothing').stderr, /There is no map "nothing"/); assert.equal(run('fly').status, 1);
  assert.equal(await readFile(join(p.root, '.denest', 'workspace.json'), 'utf8'), '{"id":"old"}');
  assert.equal(Object.keys(readStore(p.root).docs).length, 3);
});

// A Go project as Graphify 0.9.131 writes it (schema 1), cut to what is read from it.
const go = { 'main.go': 'package main\n\nfunc main() {\n\tHandleOrder("a")\n}\n\nfunc HandleOrder(id string) {\n\tprice(id)\n\tstore.Save(id)\n}\n\nfunc price(id string) int {\n\treturn lookup(id)\n}\n\nfunc lookup(id string) int { return 1 }\n', 'store.go': 'package main\n\ntype Store struct{}\n\nfunc (s *Store) Save(id string) {}\n' };
const node = (id, label, source_file, line, extra = {}) => ({ id, label, source_file, source_location: 'L' + line, _callable: true, ...extra });
const calls = (source, target, line, confidence = 'EXTRACTED') => ({ source, target, relation: 'calls', source_location: 'L' + line, confidence });
const goGraph = { graph: { schema_version: 1 }, nodes: [node('m', 'main()', 'main.go', 3), node('h', 'HandleOrder()', 'main.go', 7), node('p', 'price()', 'main.go', 12), node('l', 'lookup()', 'main.go', 16), node('s', 'Store', 'store.go', 3, { _callable_class: true }), node('v', '.Save()', 'store.go', 5),
  { id: 'f', label: 'main.go', source_file: 'main.go', source_location: 'L1' }, node('js', 'helper()', 'tool.mjs', 1)],
  links: [calls('m', 'h', 4), calls('h', 'p', 8), calls('h', 'v', 9, 'INFERRED'), calls('p', 'l', 13), { source: 's', target: 'v', relation: 'method' }, { source: 'f', target: 'm', relation: 'contains' }] };
test('a language DeNest does not read: a calls-only map from Graphify\'s graph, or how to get one', async t => {
  const p = await project(t, go);
  await assert.rejects(createMap(p, 'HandleOrder'), /Not supported yet: 2 Go files.*pip install graphifyy.*GRAPHIFY_BACKEND=none/);
  await p.write('graphify-out/graph.json', JSON.stringify(goGraph));
  const { id, graph, notSeen } = await createMap(p, 'HandleOrder');
  assert.ok(validateGraph(currentGraph(p.docs(), id)).ok);
  assert.deepEqual(graph.nodes.map(n => [n.label, n.ref]).sort(), [['HandleOrder', 'main.go:7'], ['Store.Save', 'store.go:5'], ['lookup', 'main.go:16'], ['price', 'main.go:12']].sort());
  assert.ok(!graph.layers, 'no Logic or Flow is made up');
  assert.match(notSeen, /^Calls only.*\.go/); assert.equal(graph.notes[0].text, notSeen);
  assert.equal(graph.edges.find(edge => edge.ref === 'main.go:9').confidence, 'likely');
  assert.match(mapText(graph, 'root'), /HandleOrder @ main\.go:7 \| calls: /);
  assert.ok((await refresh(p, id)).redrawn);
  // Beside code it does read, only a request that names the Go function goes there.
  await p.write('tool.mjs', leaf('helper') + `export function runTool(x) {\n  const a = helper(x);\n  return helper(a);\n}\n`);
  assert.equal((await createMap(p, 'runTool')).entry, 'tool.mjs::runTool');
  assert.equal((await createMap(p, 'HandleOrder')).entry, 'main.go::HandleOrder');
  await p.write('graphify-out/graph.json', JSON.stringify({ ...goGraph, graph: { schema_version: 2 } }));
  assert.equal((await createMap(p, 'runTool')).entry, 'tool.mjs::runTool', 'a Graphify file it cannot use is no obstacle');
  await rm(join(p.root, 'tool.mjs'));
  await assert.rejects(createMap(p, 'HandleOrder'), /format this version of DeNest does not know/);
});

const review = { 'skills/review/SKILL.md': '---\nname: review\n---\n\n# Review\n\n1. Read the **diff** and list\n   the changed files.\n2. If tests fail, fix them. Repeat until they pass.\n3. Write a short report.\n', 'scripts/check.mjs': `export function main(x) {\n  const a = load(x);\n  return judge(a);\n}\n${leaf('load')}${leaf('judge')}` };
const at = line => 'skills/review/SKILL.md:' + line;
const wording = () => ({ title: 'Reviewing', blocks: [{ id: 'read', name: 'Read the change', at: at('7-8'), quote: 'diff and list the changed files' }, { id: 'fix', name: 'Fix the tests', at: at(9), quote: 'fix them', when: 'if tests fail', runs: 'scripts/check.mjs' }, { id: 'report', name: 'Report', kind: 'result', at: at(10), quote: 'short report' }],
  arrows: [{ from: 'read', to: 'fix', label: 'files' }, { from: 'fix', to: 'report' }], frames: [{ kind: 'loop', name: 'Until the tests pass', at: at(9), quote: 'Repeat until they pass', blocks: ['fix'] }] });
test('a map of a skill: every block quotes the file, a step opens into its code, and nothing unquoted gets in', async t => {
  const p = await project(t, review), { id, graph } = await createDraft(p, wording()), logic = graph.layers.logic;
  assert.ok(validateGraph(currentGraph(p.docs(), id)).ok);
  assert.deepEqual(logic.nodes.map(n => [n.label, n.ref, n.drafted]), [['Read the change', at(7), true], ['Fix the tests', at(9), true], ['Report', at(10), true]]);
  assert.match(graph.notes[0].text, /read this flow from skills\/review\/SKILL\.md.*not checked the way code is/);
  await openInside(p, id, 'fix');
  assert.deepEqual(steps(currentGraph(p.docs(), id).subgraphs['sub:fix']).map(n => n.label), ['load', 'judge']);
  const bad = (change, message) => { const w = wording(); change(w); return assert.rejects(createDraft(p, w), message); };
  await bad(w => { w.blocks[0].quote = 'deploy to production'; }, /does not stand at/);
  await bad(w => { w.blocks[0].at = at(10); }, /does not stand at/);
  await bad(w => { delete w.frames[0].quote; }, /Until the tests pass.*quote/);
  await bad(w => { w.blocks[0].at = 'scripts/check.mjs:1'; }, /reads code itself/);
  await bad(w => { w.blocks[0].at = '../x.md:1'; }, /cannot read/);
  await bad(w => { w.arrows.pop(); }, /joined to nothing/);
  await bad(w => { w.blocks[1].runs = 'scripts/none.mjs'; }, /no class or function/);
  await p.write('scripts/tools.mjs', leaf('one') + leaf('two'));
  await bad(w => { w.blocks[1].runs = 'scripts/tools.mjs'; }, /no main part.*one, two/);
  await bad(w => { w.steps = []; }, /Unknown: steps/);
});
test('a map of a skill follows the file: edits are asked for, read again, and lost lines are marked', async t => {
  const p = await project(t, review), { id } = await createDraft(p, wording());
  const request = send(p, id, model => model.dispatch({ type: 'addBlockNote', nodeId: 'report', text: 'Keep it to five lines' }));
  assert.match(requestText(pendingRequests(p.docs())[0], p.docs()), /change the instructions in skills\/review\/SKILL\.md.*[\s\S]*five lines[\s\S]*denest draft --request/);
  await assert.rejects(finishRequest(p, request, 'Done'), /denest draft --request/);
  await assert.rejects(createDraft(p, wording(), { map: id, request }), /have not changed/);
  await p.write('skills/review/SKILL.md', review['skills/review/SKILL.md'].replace('# Review', '# Review\n\nBe kind.').replace('short report', 'report of five lines'));
  const { graph, gone } = await refresh(p, id), node = key => graph.layers.logic.nodes.find(n => n.id === key);
  assert.deepEqual([gone, node('report').stale, node('read').ref, node('fix').ref], [['Report'], true, at(9), at(11)], 'what moved is found again, what is gone is said');
  const next = wording(); next.blocks = next.blocks.map((b, i) => ({ ...b, at: [at('9-10'), at(11), at(12)][i] })); next.blocks[2].quote = 'report of five lines'; next.frames[0].at = at(11);
  await createDraft(p, next, { map: id, request, note: 'Five lines now.' });
  const last = currentGraph(p.docs(), id).layers.logic.nodes.find(n => n.id === 'report');
  assert.ok(!last.stale); assert.equal(last.blockNotes[0].text, 'Keep it to five lines'); assert.deepEqual(pendingRequests(p.docs()), []);
});
test('a request that names a file gets that file or an answer, never a flow from somewhere else', async t => {
  const p = await project(t, { ...review, ...shop, 'data.csv': 'a,b' });
  await assert.rejects(createMap(p, 'skills/review/SKILL.md'), /holds instructions.*denest draft/);
  await assert.rejects(createMap(p, 'the flow of docs/none.md'), /There is no file docs\/none\.md/);
  await assert.rejects(createMap(p, 'data.csv'), /cannot read a flow from data\.csv/);
  assert.equal((await createMap(p, 'what scripts/check.mjs does')).entry, 'scripts/check.mjs::main');
  assert.equal((await createMap(p, 'src/shop.mjs')).entry, 'src/shop.mjs::checkout');
});

const gitIn = (root, ...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const branch = { 'src/app.mjs': `import { check, pack, send, label } from './steps.mjs';\nexport function checkout(order, gift) {\n  const good = check(order);\n  const named = label(good);\n  const parcel = pack(named);\n  return send(parcel);\n}\n`, 'src/steps.mjs': ['check', 'label', 'send', 'lonely'].map(leaf).join('') + `export function pack(x) {\n  const a = fold(x);\n  return tape(a);\n}\n` + leaf('fold') + leaf('tape') };
async function twoBranches(t) {
  const p = await project(t, branch);
  gitIn(p.root, 'init', '-q', '-b', 'main'); gitIn(p.root, 'add', 'src'); gitIn(p.root, 'commit', '-qm', 'a'); gitIn(p.root, 'checkout', '-qb', 'feature');
  await p.write('src/app.mjs', branch['src/app.mjs'].replace("send, label", 'send, weigh').replace('  const named = label(good);\n', '  const named = weigh(good);\n'));
  await p.write('src/steps.mjs', branch['src/steps.mjs'].replace(leaf('label'), leaf('weigh').replace('y * 2', 'y - 8')).replace(leaf('check'), leaf('check').replace('y * 2', 'y * 3')).replace(leaf('fold'), leaf('fold').replace('y + 1', 'y + 5')).replace(leaf('lonely'), leaf('lonely').replace('y + 1', 'y + 9')));
  return p;
}
const diffs = graph => Object.fromEntries(steps(graph).map(n => [n.label, n.diff ?? 'same']));
test('two branches as one map: added, deleted, modified and changed inside, with nothing touched in the project', async t => {
  const p = await twoBranches(t), before = [gitIn(p.root, 'status', '--porcelain'), gitIn(p.root, 'rev-parse', 'HEAD'), gitIn(p.root, 'stash', 'list')];
  const { id: map } = await createMap(p, 'checkout'), about = currentGraph(p.docs(), map);
  await refineMap(p, map, { blocks: { [step(about, 'send').id]: { name: 'Ship it' } }, sections: [{ name: 'Begin', blocks: [step(about, 'check').id, step(about, 'weigh').id] }] });
  const made = await createComparison(p, 'main', { from: map }), { graph, compare } = made;
  assert.ok(validateGraph(currentGraph(p.docs(), made.id)).ok);
  assert.deepEqual(diffs(graph), { check: 'modified', weigh: 'added', pack: 'inside', 'Ship it': 'same', label: 'deleted' });
  assert.equal(step(graph, 'check').diffNote, '+1 −1 lines');
  assert.match(step(graph, 'label').ref, /^main:src\/steps\.mjs:\d+$/);
  assert.deepEqual([compare.added, compare.deleted, compare.elsewhere, compare.self], [1, 1, 1, 'checkout']);
  assert.match(graph.notes[0].text, /modified: lonely/);
  assert.ok(!graph.layers.logic.groups.some(g => g.folded), 'nothing is hidden in a closed section');
  const inner = graph.subgraphs['sub:' + step(graph, 'pack').id];
  assert.deepEqual(diffs(inner), { fold: 'modified', tape: 'same' });
  assert.deepEqual([gitIn(p.root, 'status', '--porcelain').replace('?? .denest/\n', ''), gitIn(p.root, 'rev-parse', 'HEAD'), gitIn(p.root, 'stash', 'list')], [before[0].replace('?? .denest/\n', ''), before[1], before[2]]);
  // The other way round, without checking either out, and compared again after a change.
  gitIn(p.root, 'add', 'src'); gitIn(p.root, 'commit', '-qm', 'b');
  const back = (await createComparison(p, 'feature', { head: 'main', intent: 'checkout' })).graph;
  assert.deepEqual([diffs(back).weigh, diffs(back).label], ['deleted', 'added']);
  await p.write('src/steps.mjs', (await readFile(join(p.root, 'src/steps.mjs'), 'utf8')).replace('y * 3', 'y * 2'));
  assert.equal(diffs((await refresh(p, made.id)).graph).check, 'same');
  await closeMap(p, made.id);
  assert.ok(p.docs()['pipelines/' + made.id].deleted);
});
test('a comparison without a flow takes the one with the most changes; moved code is not deleted and added; mistakes are explained', async t => {
  const p = await twoBranches(t);
  assert.equal((await createComparison(p, 'main')).graph.engine.entry, 'src/app.mjs::checkout');
  await assert.rejects(createComparison(p, 'nothing'), /no branch or commit "nothing".*main/);
  await assert.rejects(createComparison(p, '--upload-pack=x'), /no branch or commit/);
  gitIn(p.root, 'checkout', '-q', '--', 'src');
  await p.write('src/steps.mjs', branch['src/steps.mjs'].replace(leaf('send'), '')); await p.write('src/post.mjs', leaf('send')); await p.write('src/app.mjs', branch['src/app.mjs'].replace('pack, send, label }', 'pack, label }').replace('export', "import { send } from './post.mjs';\nexport"));
  const moved = step((await createComparison(p, 'main', { intent: 'checkout' })).graph, 'send');
  assert.deepEqual([moved.diff, moved.diffNote], ['modified', 'moved from src/steps.mjs']);
  await rm(join(p.root, 'src/post.mjs')); gitIn(p.root, 'checkout', '-q', '--', 'src');
  assert.equal((await createComparison(p, 'main')).same, true);
  await assert.rejects(createComparison(await project(t, shop), 'main'), /not in a git repository/);
});
