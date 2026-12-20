// A flow can be followed from its start to every end, and what DeNest gets wrong can be put right with proof.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkLevel, checkText } from '../src/map/check.mjs';
import { currentGraph } from '../src/map/maps.mjs';
import { checkingState } from '../src/canvas/sync.js';
import { correctAll, createMap, fixMap, openInside, refineMap, refresh, reviewMap } from '../src/map/project.mjs';

const python = ['python3', 'python', 'py'].some(name => spawnSync(name, ['-c', 'import sys; sys.exit(sys.version_info[0] != 3)']).status === 0), needsPython = { skip: !python && 'Python 3 is not installed' };
async function project(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'denest-flow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async files => { for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); } };
  await put(files);
  let docs = {}, revision = 0;
  return { root, put, docs: () => docs, store: {
    read: async () => ({ docs: structuredClone(docs), revision }),
    commit: async (operations, expected) => {
      if (expected != null && expected !== revision) throw Object.assign(Error('changed'), { status: 409 });
      const next = structuredClone(docs);
      for (const { op, path, data } of operations) next[path] = op === 'update' ? { ...next[path], ...structuredClone(data) } : structuredClone(data);
      docs = next; revision++;
    } } };
}
const logicOf = graph => graph.layers.logic, find = (graph, label) => logicOf(graph).nodes.find(n => n.label === label || n.label.endsWith('.' + label));
const arrow = (graph, from, to) => logicOf(graph).edges.find(e => e.from === find(graph, from)?.id && e.to === find(graph, to)?.id);
const server = `class Speech:
    def stream(self, requests, context):
        source = iter(requests)
        first = next(source)
        check_settings(first, context)
        if self.active >= self.limit:
            context.abort(8, "Too many")
        call = open_call(self.model, first.config, context)
        yield from call.run(source)


def check_settings(first, context):
    if not first.HasField("config"):
        context.abort(3, "No settings")


def open_call(model, config, context):
    call = Call(model, config)
    context.add_callback(call.close)
    return call


class Call:
    def __init__(self, model, config):
        self.model = model
        self.config = config

    def run(self, source):
        for request in source:
            yield decode(self.model, request)

    def close(self):
        self.config = None


def decode(model, request):
    return model.read(request)
`;

test('a streamed answer reaches the result, and refusing ends the flow instead of feeding the next step', needsPython, async t => {
  const p = await project(t, { 'server.py': server }), { graph } = await createMap(p, 'Speech.stream');
  assert.ok(arrow(graph, 'run', 'result'), 'what is yielded is the result');
  assert.match(find(graph, 'result').desc, /piece by piece/);
  const refuse = find(graph, 'context.abort');
  assert.equal(refuse.kind, 'step', 'what it does is known');
  assert.equal(refuse.when, 'if self.active ≥ self.limit');
  assert.equal(arrow(graph, 'context.abort', 'error').kind, 'fail');
  assert.equal(arrow(graph, 'context.abort', 'open_call'), undefined, 'no data comes out of a refusal');
  assert.equal(arrow(graph, 'check_settings', 'open_call').kind, 'order', 'the usual way on is shown');
  assert.deepEqual(checkLevel(logicOf(graph)).flow, []);
});

test('JavaScript generators, conditions and their opposite', async t => {
  const p = await project(t, { 'a.ts': `export async function* answer(question: string, user: any) {
  if (!user.allowed) { refuse(user); return }
  const parts = split(question)
  if (parts.length > 3) warn(parts)
  for (const part of parts) {
    const text = await solve(part)
    yield text
  }
}
${['refuse', 'split', 'warn', 'solve'].map(name => `function ${name}(value: any) { return value }`).join('\n')}\n` });
  const { graph } = await createMap(p, 'answer');
  assert.equal(find(graph, 'refuse').when, 'if not user.allowed');
  assert.equal(find(graph, 'warn').when, 'if parts.length > 3', 'a function of the project is not taken for logging');
  assert.ok(arrow(graph, 'solve', 'result'));
  const loop = logicOf(graph).groups.find(g => g.kind === 'loop');
  assert.ok(!loop.members.includes(find(graph, 'result').id), 'the result belongs to the whole flow');
});

test('steps that hand on no data are joined in order, never across two paths', async t => {
  const p = await project(t, { 'a.js': `export function save(order, fast) {\n  check(order);\n  if (fast) { send(order); } else { queue(order); }\n  log_out();\n  close(order);\n}\n${['check', 'send', 'queue', 'log_out', 'close'].map(name => `function ${name}(value) { return value; }`).join('\n')}\n` });
  const { graph } = await createMap(p, 'save');
  for (const [from, to] of [['check', 'send'], ['check', 'queue'], ['send', 'log_out'], ['queue', 'log_out'], ['log_out', 'close'], ['close', 'done']]) assert.equal(arrow(graph, from, to)?.kind, 'order', `${from} then ${to}`);
  assert.equal(arrow(graph, 'send', 'queue'), undefined);
  assert.deepEqual(checkLevel(logicOf(graph)).flow, []);
});

test('the check names missing ends, loose steps and what is not known', () => {
  const n = (id, more) => ({ id, label: id, kind: 'step', ...more }), layer = { nodes: [n('a'), n('b'), n('c', { kind: 'component', call: { in: 'x.py::f', line: 4 } }), n('d', { when: 'if … (x)' })], edges: [{ id: 'e', from: 'a', to: 'b', kind: 'data' }], groups: [], notShown: ['tidy'] };
  const { flow, unknown, silent } = checkLevel(layer);
  assert.match(flow.join('\n'), /no end[\s\S]*Nothing leads to these.*c "c", d "d"/);
  assert.match(unknown.join('\n'), /x\.py:4: DeNest does not know[\s\S]*condition could not be read[\s\S]*tidy/);
  assert.equal(silent.length, 4);
});

test('the agent fixes a map with the line that shows it, and the fix stays while the line does', needsPython, async t => {
  const p = await project(t, { 'server.py': server }), { id, graph } = await createMap(p, 'Speech.stream'), run = find(graph, 'run').id, open = find(graph, 'open_call').id, result = find(graph, 'result').id, refuse = find(graph, 'context.abort').id;
  const step = { id: 'greet', name: 'Greet the caller', desc: 'Says hello.', at: 'server.py:9', quote: 'yield from call.run' };
  await assert.rejects(fixMap(p, id, { add: [{ ...step, quote: 'greet(caller)' }] }), /does not stand at server\.py:9/);
  await assert.rejects(fixMap(p, id, { connect: [{ from: open, to: result, at: 'server.py:99', quote: 'x = 1' }] }), /has only/);
  await assert.rejects(fixMap(p, id, { remove: [{ block: refuse, at: 'server.py:7', quote: 'context.abort(' }] }), /"why"/);
  await assert.rejects(fixMap(p, id, { remove: [{ from: refuse, to: open, why: 'x', at: 'server.py:7', quote: 'context.abort(' }] }), /no such arrow/);
  await assert.rejects(fixMap(p, id, { add: [step] }), /joined to nothing/);
  const fixed = (await fixMap(p, id, { add: [step], connect: [{ from: open, to: 'greet', at: 'server.py:8-9', quote: 'call = open_call' }, { from: 'greet', to: run, data: 'hello', at: 'server.py:9', quote: 'call.run(source)' }], remove: [{ block: refuse, why: 'a test', at: 'server.py:7', quote: 'context.abort(' }] })).graph;
  assert.equal(find(fixed, 'Greet the caller').fixed.ref, 'server.py:9');
  assert.equal(arrow(fixed, 'Greet the caller', 'run').label, 'hello');
  assert.equal(find(fixed, 'context.abort'), undefined);
  assert.ok(Number.isFinite(find(fixed, 'Greet the caller').x));
  // Moved two lines down: still there. Gone from the code: left out, and said.
  await p.put({ 'server.py': '# one\n# two\n' + server });
  const again = await refresh(p, id);
  assert.equal(find(again.graph, 'Greet the caller').fixed.ref, 'server.py:11');
  assert.equal(arrow(again.graph, 'open_call', 'Greet the caller').kind, 'order');
  assert.deepEqual(again.fixesGone, []);
  await p.put({ 'server.py': server.replace('yield from call.run(source)', 'return call.run(source)') });
  const last = await refresh(p, id);
  assert.ok(last.fixesGone.includes('Greet the caller'));
  assert.equal(find(last.graph, 'Greet the caller'), undefined);
});

test('removing a block takes its inside along, and an opened inside can be fixed too', needsPython, async t => {
  const p = await project(t, { 'server.py': server }), { id, graph } = await createMap(p, 'Speech.stream'), open = find(graph, 'open_call');
  if (!open.child) await openInside(p, id, open.id);
  const key = find(currentGraph(p.docs(), id), 'open_call').child, inner = currentGraph(p.docs(), id).subgraphs[key].layers.logic, made = inner.nodes.find(n => /Call/.test(n.label) && n.kind === 'step');
  await fixMap(p, id, { add: [{ id: 'tell', name: 'Tell the caller', desc: 'x', level: key, at: 'server.py:20', quote: 'return call' }], connect: [{ from: made.id, to: 'tell', at: 'server.py:20', quote: 'return call' }] });
  assert.ok((await refresh(p, id)).graph.subgraphs[key].layers.logic.nodes.some(n => n.label === 'Tell the caller'));
  const now = currentGraph(p.docs(), id), gone = (await fixMap(p, id, { remove: [{ block: find(now, 'open_call').id, why: 'a test', at: 'server.py:8', quote: 'open_call(' }] })).graph;
  assert.equal(gone.subgraphs[key], undefined);
});

test('several corrections are checked together and the map is drawn again once', needsPython, async t => {
  const p = await project(t, { 'a.py': 'class App:\n    def run(self, x):\n        a = self.first(x)\n        return self.second(a)\n\n\ndef one(x):\n    y = x + 1\n    return y\n\n\ndef two(x):\n    y = x * 2\n    return y\n\n\ndef build(app):\n    app.first = one\n    app.second = two\n' });
  const { id, graph } = await createMap(p, 'App.run'), block = name => logicOf(graph).nodes.find(n => n.call?.place?.endsWith(name)).id;
  const items = [{ block: block('first'), runs: [{ code: 'one' }], evidence: ['a.py:17'] }, { block: block('second'), runs: [{ code: 'two' }], evidence: ['a.py:18'] }];
  await assert.rejects(correctAll(p, { map: id, items: [items[0], { ...items[0], runs: [{ code: 'two' }] }] }), /keeps one for each call name/);
  const result = await correctAll(p, { map: id, items });
  assert.deepEqual(result.told.map(item => item.checked), [true, true]);
  assert.equal(result.version, 'v2', 'drawn once');
  assert.deepEqual(['one', 'two'].map(name => !!find(result.graph, name)), [true, true]);
});

test('a block explains itself: a line under its name and a full description, kept when drawn again', needsPython, async t => {
  const p = await project(t, { 'server.py': server }), { id, graph } = await createMap(p, 'Speech.stream'), open = find(graph, 'open_call').id, desc = 'Takes the settings. '.repeat(20).trim();
  assert.equal(find((await refineMap(p, id, { blocks: { [find(graph, 'result').id]: { brief: 'Texts, one by one' } } })).graph, 'result').desc, 'Texts, one by one', 'an end has no line under its name, so its description says it');
  await assert.rejects(refineMap(p, id, { blocks: { [open]: { title: 'x' } } }), /unknown title/);
  await refineMap(p, id, { blocks: { [open]: { name: 'Open the call', brief: 'One per stream, closed when the caller leaves', desc } } });
  const block = find((await refresh(p, id)).graph, 'Open the call');
  assert.deepEqual([block.brief, block.desc, block.h], ['One per stream, closed when the caller leaves', desc, 84]);
  assert.match(checkText(currentGraph(p.docs(), id), 'root', 'server.py:2-9'), /compare it with server\.py:2-9/);
  await reviewMap(p, id, 'read all of stream');
  assert.match(checkText(currentGraph(p.docs(), id)), /compared with the code \(read all of stream\)/);
});

test('a new map says it is being checked until it agrees with the code and every step is explained', needsPython, async t => {
  const p = await project(t, { 'server.py': server }), { id, graph } = await createMap(p, 'Speech.stream', { check: true }), meta = () => p.docs()[`pipelines/${id}/meta/main`], steps = checkLevel(logicOf(graph)).silent.map(n => n.id);
  assert.equal(meta().checking.step, 'compare');
  assert.equal(checkingState(meta()), 'running');
  assert.equal(checkingState(meta(), Date.now() + 6 * 60000), 'stopped', 'an agent that went away does not lock the map');
  await refineMap(p, id, { blocks: { [steps[0]]: { desc: 'x' } } });
  assert.equal(meta().checking.step, 'explain');
  assert.equal((await reviewMap(p, id)).left, steps.length - 1);
  assert.ok(meta().checking, 'not done while steps are unexplained');
  await refineMap(p, id, { blocks: Object.fromEntries(steps.map(key => [key, { desc: 'x' }])) });
  assert.equal(meta().checking, null);
  await refineMap(p, id, { blocks: { [steps[0]]: { desc: 'y' } } });
  assert.equal(meta().checking, null, 'later wording does not start it again');
  await refresh(p, id, { check: true });
  assert.ok(meta().checking, 'new code has to be compared again');
  const quiet = await createMap(p, 'Speech.stream');
  assert.equal(p.docs()[`pipelines/${quiet.id}/meta/main`].checking, undefined);
});
