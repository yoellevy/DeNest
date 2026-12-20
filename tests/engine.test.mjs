import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFacts } from '../src/read/facts.mjs';
import { buildGraph } from '../src/map/resolve.mjs';
import { chooseEntry, flowMap, overviewMap, maxBoxes } from '../src/map/select.mjs';
import { validateGraph } from '../src/canvas/graph.js';

const sentinel = 'PRIVATE_SOURCE_SENTINEL';

// A small app that exercises each kind of connection the engine follows.
const files = {
  'server/store.mjs': `export class Store {\n  save(job) { this.last = job; }\n  load(id) { return this.last; }\n}\n`,
  'server/jobs.mjs': `import { Store } from './store.mjs';\nexport class Jobs {\n  constructor(store) { this.store = store; }\n  submit(name) {\n    const job = { name, status: 'queued' };\n    this.store.save(job);\n    return job;\n  }\n  tick() {\n    const job = this.store.load();\n    if (job.status === 'queued') this.run(job);\n  }\n  run(job) { job.status = 'running'; }\n}\n`,
  'server/app.mjs': `import { Store } from './store.mjs';\nimport { Jobs } from './jobs.mjs';\n// ${sentinel} in a comment\nconst secret = '${sentinel}';\nexport function start() {\n  const store = new Store();\n  const jobs = new Jobs(store);\n  return (req, res) => {\n    const url = new URL(req.url, 'http://x');\n    if (req.method === 'POST' && url.pathname === '/api/jobs') { jobs.submit('build'); return res.end(); }\n    if (url.pathname === '/health') return res.end('ok');\n  };\n}\nexport function tools(server, jobs) {\n  server.tool('queue_build', {}, async () => jobs.submit('build'));\n}\n`,
  'web/client.js': `export async function requestBuild() {\n  await fetch('/api/jobs', { method: 'POST' });\n  render();\n}\nfunction render() { return 1; }\n`,
  'agent/cli.mjs': `export async function runBuild(call) {\n  return call('queue_build', {});\n}\n`,
};

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'denest-engine-'));
  for (const [path, text] of Object.entries(files)) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text); }
  return root;
}

test('engine resolves classes, injected collaborators, routes, tools and queues from facts', async () => {
  const root = await workspace();
  try {
    const { facts } = await extractFacts(root);
    const graph = buildGraph(facts);
    const edge = (from, to) => graph.edges.get(from)?.find(item => item.to === to);
    assert.equal(edge('server/jobs.mjs::Jobs.submit', 'server/store.mjs::Store.save')?.confidence, 'proven', 'this.store comes from the constructor argument new Jobs(store)');
    assert.equal(edge('web/client.js::requestBuild', 'server/app.mjs::route POST /api/jobs@10')?.rule, 'http');
    assert.equal(edge('agent/cli.mjs::runBuild', 'server/app.mjs::tool queue_build')?.rule, 'tool');
    assert.equal(edge('server/jobs.mjs::Jobs.submit', 'server/jobs.mjs::Jobs.tick')?.rule, 'queue');
    assert.ok(edge('server/app.mjs::route POST /api/jobs@10', 'server/jobs.mjs::Jobs.submit'));
    const map = flowMap(graph, chooseEntry(graph, 'how requestBuild queues a build').id);
    assert.equal(map.graph.nodes[0].engine.unit, 'web/client.js::requestBuild');
    assert.ok(validateGraph({ id: 'v1', ...map.graph }).ok);
    for (const level of [map.graph, ...Object.values(map.graph.subgraphs)]) assert.ok(level.nodes.length <= maxBoxes);
    const overview = overviewMap(graph);
    assert.deepEqual(overview.graph.nodes.map(node => node.label).sort(), ['agent', 'server', 'web']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('engine follows values into functions and onto other objects, and keeps local functions local', async () => {
  const root = await mkdtemp(join(tmpdir(), 'denest-engine-'));
  const sources = {
    'srv/service.mjs': `export class Service {
  constructor() { this.engine = null; }
  enqueue(job) { return job; }
}
`,
    'srv/engine.mjs': `export class Engine {
  constructor(service) { this.service = service; service.engine = this; }
  map(args) { return args; }
}
`,
    'srv/tools.mjs': `export function createTools(service, tool) {
  tool('map_code', args => service.engine.map(args));
}
`,
    'srv/main.mjs': `import { Service } from './service.mjs';
import { Engine } from './engine.mjs';
import { createTools } from './tools.mjs';
export function main(lane) {
  const service = new Service();
  new Engine(service);
  const enqueue = lane ? lane() : null;
  service.write = action => enqueue(action);
  createTools(service, () => {});
}
`,
  };
  try {
    for (const [path, text] of Object.entries(sources)) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text); }
    const graph = buildGraph((await extractFacts(root)).facts);
    const targets = from => (graph.edges.get(from) ?? []).map(item => item.to);
    assert.deepEqual(targets('srv/tools.mjs::tool map_code'), ['srv/engine.mjs::Engine.map'], 'service is typed from the call site, engine from service.engine = this');
    assert.deepEqual(targets('srv/main.mjs::main.write'), [], 'a call to a local variable never resolves to a same-named method elsewhere');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Python: imports and re-exports, objects, layers called through forward, and models chosen from a registry', async (t) => {
  const { spawnSync } = await import('node:child_process');
  if (![['py', '-3'], ['python3'], ['python']].some(([cmd, ...args]) => spawnSync(cmd, [...args, '--version']).status === 0)) return t.skip('Python 3 is not installed');
  const root = await mkdtemp(join(tmpdir(), 'denest-python-'));
  const sources = {
    'pkg/__init__.py': 'from pkg.sampler import Sampler\n',
    'pkg/sampler.py': 'class Sampler:\n    def __init__(self, model):\n        self.model = model\n    def sample(self, x):\n        return self.model(x)\n',
    'pkg/registry.py': 'MODELS = Registry()\ndef build_model(cfg):\n    model = MODELS.build(cfg)\n    return model\n',
    'pkg/nets.py': 'import torch.nn as nn\nfrom pkg.registry import MODELS\nclass Block(nn.Module):\n    def __init__(self):\n        self.attn = Attention()\n    def forward(self, x):\n        return self.attn(x)\nclass Attention(nn.Module):\n    def forward(self, x):\n        return x\n@MODELS.register_module()\nclass Net(nn.Module):\n    def __init__(self):\n        self.blocks = nn.ModuleList([Block() for _ in range(4)])\n    def forward(self, x):\n        for block in self.blocks:\n            x = block(x)\n        return x\n',
    'app.py': 'import torch\nfrom pkg import Sampler\nfrom pkg.registry import build_model\nclass Pipeline:\n    def __init__(self, cfg):\n        self.model = build_model(cfg).to("cuda")\n    def run(self, x):\n        sampler = Sampler(self.model)\n        out = sampler.sample(x)\n        return torch.clamp(out, 0, 1)\n',
  };
  try {
    for (const [path, text] of Object.entries(sources)) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text); }
    const graph = buildGraph((await extractFacts(root)).facts);
    const targets = from => (graph.edges.get(from) ?? []).map(item => item.to.split('::')[1]);
    assert.ok(targets('app.py::Pipeline.run').includes('Sampler.sample'), 'sampler = Sampler(...) types the variable, through the package re-export');
    assert.ok(targets('app.py::Pipeline.run').includes('Sampler.__init__'), 'calling a class constructs it');
    assert.deepEqual(targets('pkg/sampler.py::Sampler.sample'), ['Net.forward'], 'self.model comes from the registry, built in the pipeline');
    assert.deepEqual(targets('pkg/nets.py::Net.forward'), ['Block.forward'], 'each layer in a ModuleList runs its forward');
    assert.deepEqual(targets('pkg/nets.py::Block.forward'), ['Attention.forward']);
    const { flowMap } = await import('../src/map/select.mjs');
    assert.deepEqual(flowMap(graph, 'app.py::Pipeline.run').gaps.libraries, ['torch'], 'library calls are named, not counted as gaps');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Flow layer: steps in order, either/or, loops, work inside a call, work for later, and phases for long floors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'denest-flow-'));
  const sources = {
    'app.mjs': `export function run(items, fast) {
  prepare();
  if (fast) quick(); else slow();
  for (const item of items) handle(item);
  items.filter(item => { if (!item) return false; return check(item); });
  store.write(() => { save(); publish(); });
  setTimeout(cleanup, 10);
  return done();
}
export function long() { a1(); a2(); a3(); a4(); a5(); a6(); a7(); a8(); a9(); a10(); a11(); a12(); a13(); a14(); }
${['prepare', 'quick', 'slow', 'handle', 'check', 'save', 'publish', 'cleanup', 'done', ...Array.from({ length: 14 }, (_, i) => 'a' + (i + 1))].map(name => `function ${name}() { return helper${name}(); }\nfunction helper${name}() { return 1; }\n`).join('')}
class Store { write(fn) { return fn(); } }
const store = new Store();
`,
  };
  try {
    for (const [path, text] of Object.entries(sources)) await writeFile(join(root, path), text);
    const graph = buildGraph((await extractFacts(root)).facts);
    const flow = flowMap(graph, 'app.mjs::run').graph.layers.flow;
    const label = id => flow.nodes.find(node => node.id === id)?.label;
    const next = id => flow.edges.filter(edge => edge.from === id).map(edge => label(edge.to));
    const byLabel = name => flow.nodes.find(node => node.label === name);
    assert.deepEqual(next(byLabel('run').id), ['prepare'], 'the flow starts with the first call');
    const fork = flow.nodes.find(node => node.kind === 'decision');
    assert.equal(fork.label, 'depends on fast');
    assert.deepEqual(next(fork.id).sort(), ['quick', 'slow']);
    assert.ok(flow.groups.some(group => group.kind === 'loop' && group.label === '↻ for each items' && group.members.includes(byLabel('handle').id)));
    assert.ok(byLabel('check'), 'a return inside a callback does not end the function');
    assert.ok(flow.groups.some(group => group.kind === 'inside' && group.members.includes(byLabel('save').id)), 'a callback passed to a call runs inside it');
    assert.ok(byLabel('later: cleanup')?.uncertain, 'scheduled work is drawn as later');
    assert.ok(byLabel('done'));
    assert.ok(validateGraph({ id: 'v1', ...flowMap(graph, 'app.mjs::run').graph }).ok);
    const longFlow = flowMap(graph, 'app.mjs::long').graph.layers.flow;
    assert.ok(longFlow.groups.some(group => group.kind === 'phase' && group.collapsed), 'a long floor folds into closed phases');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('reader facts carry structure and never source text', async () => {
  const root = await workspace();
  try {
    const { facts } = await extractFacts(root);
    const wire = JSON.stringify([...facts.values()]);
    assert.ok(!wire.includes(sentinel));
    assert.ok(!wire.includes('http://x'), 'only path-like strings are kept');
    assert.ok(wire.includes('/api/jobs'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('GDScript return dispatches still become facts on the call line', async () => {
  const { GDScriptAdapter } = await import('../src/read/adapters.mjs');
  const { compactFile } = await import('../src/read/facts.mjs');
  const text = 'func fire():\n\tif blocked:\n\t\treturn splash()\n\treturn water.spray(dir)\n\nfunc splash():\n\tpass\n';
  const facts = compactFile({ path: 'fire.gd', hash: 'a'.repeat(64), lines: 7, lang: 'gdscript' }, new GDScriptAdapter().extract({ artifactId: 'a', text }));
  assert.deepEqual(facts.refs.filter(ref => ref[0] === 'op' && ref[2].startsWith('return ')).map(ref => [ref[2], ref[3]]), [['return splash', 3], ['return water.spray', 4]]);
});

test('the reader refuses secret files and paths outside the workspace, and never keeps secret-like strings', async () => {
  const { boundedRead } = await import('../src/read/scanner.mjs');
  const root = await mkdtemp(join(tmpdir(), 'denest-policy-'));
  try {
    await writeFile(join(root, '.env'), 'TOKEN=secret');
    await writeFile(join(root, 'flow.js'), "export async function run(call) {\n  await call('report_progress', { token: 'sk_live_AbC123' });\n  await call('sk_live_AbC123');\n}\n");
    await assert.rejects(boundedRead(root, '../outside'), /Unsafe/);
    await assert.rejects(boundedRead(root, '.env'), /excludes/);
    const { facts } = await extractFacts(root);
    assert.ok(!facts.has('.env'));
    const wire = JSON.stringify([...facts.values()]);
    assert.ok(wire.includes('report_progress'), 'snake_case hand-off names are kept');
    assert.ok(!wire.includes('sk_live'), 'free-form strings such as keys never become facts');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Logic: a for loop that gives its list name to a new list does not go around; one that adds to the same list does', async () => {
  const { logicFloor } = await import('../src/map/logic.mjs');
  const { LevelBuilder, helpers, defaultLabel } = await import('../src/map/select.mjs');
  const root = await mkdtemp(join(tmpdir(), 'denest-loop-'));
  const calls = ['setup', 'warm', 'prepare', 'encode', 'finish', 'expand', 'work'];
  await writeFile(join(root, 'gen.py'), `def run(prompts, n):
    setup(n)
    warm(n)
    for prompt in prompts:
        prompts = []
        for _ in range(n):
            prompts.append(prepare(prompt))
        out = encode(prompts)
        finish(out)

def grow(queue):
    setup(queue)
    warm(queue)
    for item in queue:
        queue.append(expand(item))
        out = work(queue)
        finish(out)

${calls.map(name => `def ${name}(x):\n    return x\n`).join('\n')}`);
  try {
    const graph = buildGraph((await extractFacts(root)).facts);
    const level = unit => {
      const builder = new LevelBuilder(graph);
      return logicFloor(graph, unit, { builder, label: defaultLabel, skip: helpers(graph), depth: 0, floors: {}, budget: { floors: 4 }, maxBlocks: 4 });
    };
    const around = lv => lv.edges.filter(edge => edge.kind === 'loop').flatMap(edge => edge.names);
    const run = level('gen.py::run'), grow = level('gen.py::grow');
    assert.ok(run.nodes.some(node => node.kind === 'region'), 'the loop body is shown as one block');
    assert.ok(grow.nodes.some(node => node.kind === 'region'));
    assert.ok(!around(run).includes('prompts'), 'a new list under the same name does not feed the next round');
    assert.ok(around(grow).includes('queue'), 'adding to the list being walked does');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Logic: only a value that can survive from the previous round goes around again', async () => {
  const { logicFloor } = await import('../src/map/logic.mjs');
  const { LevelBuilder, helpers, defaultLabel } = await import('../src/map/select.mjs');
  const root = await mkdtemp(join(tmpdir(), 'denest-around-'));
  const calls = ['sampler', 'decode', 'resize', 'denoise', 'tweak', 'start', 'advance'];
  await writeFile(join(root, 'gen.py'), `def images(prompts, fast, crop):
    for prompt in prompts:
        if fast:
            sample = sampler(prompt)
        elif crop:
            sample = start(prompt)
        sample = decode(sample)
        if crop:
            sample = resize(sample)

def steps(times):
    x = start(times)
    for t in times:
        if t:
            x = tweak(x)
        x = x.float()
        x = denoise(x)

def count(times):
    total = 0
    for t in times:
        total = advance(total)

${calls.map(name => `def ${name}(x):\n    return x\n`).join('\n')}`);
  try {
    const graph = buildGraph((await extractFacts(root)).facts);
    const around = unit => {
      const level = logicFloor(graph, unit, { builder: new LevelBuilder(graph), label: defaultLabel, skip: helpers(graph), depth: 0, floors: {}, budget: { floors: 4 } });
      const name = id => level.nodes.find(node => node.id === id)?.label;
      return level.edges.filter(edge => edge.kind === 'loop').map(edge => `${name(edge.from)}>${name(edge.to)}`).sort();
    };
    assert.deepEqual(around('gen.py::images'), [], 'sample is made fresh every round');
    assert.deepEqual(around('gen.py::steps'), ['denoise>denoise', 'denoise>tweak'], 'x is carried, also past the branch that may skip tweak');
    assert.deepEqual(around('gen.py::count'), ['advance>advance'], 'a total started before the loop is carried');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('files the reader cannot read are explained, and Python installed later is picked up', async () => {
  const { readProblems } = await import('../src/read/facts.mjs');
  const { AdapterRegistry, PythonAdapter } = await import('../src/read/adapters.mjs');
  const root = await mkdtemp(join(tmpdir(), 'denest-unread-')), cacheFile = join(root, '.cache', 'facts.gz');
  const noPython = () => { const adapter = new PythonAdapter(); adapter.run = () => { adapter.missing = true; throw Error('no python'); }; return new AdapterRegistry([adapter]); };
  try {
    await writeFile(join(root, 'a.py'), 'def go(x):\n    return x\n');
    const without = await extractFacts(root, { cacheFile, registry: noPython() });
    assert.equal(without.problems.blocking, true);
    assert.match(without.problems.notes.join(' '), /Python 3 was not found.*Install Python 3/);
    // Nothing about the file changed: the failed read is not remembered, and its facts differ from the failed ones.
    const later = await extractFacts(root, { cacheFile });
    assert.equal(later.problems.blocking, false);
    assert.equal(later.facts.get('a.py').symbols.length, 1);
    assert.notEqual(later.facts.get('a.py').hash, without.facts.get('a.py').hash, 'the server is sent the real facts');
    assert.equal((await extractFacts(root, { cacheFile })).read, 0, 'a file that was read is reused');
    await writeFile(join(root, 'page.vue'), '<template></template>');
    const mixed = await extractFacts(root, { cacheFile });
    assert.equal(mixed.problems.blocking, false);
    assert.match(mixed.problems.notes.join(' '), /Not supported yet: 1 Vue file/);
    assert.match(readProblems(new Map()).notes[0], /No code was found/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('what leaves the computer: names, calls and local paths; never prose, strings, comments or full addresses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'denest-privacy-'));
  try {
    await writeFile(join(root, 'NOTES.md'), '# HEADMARK launch plan\n\nBODYMARK\n');
    await writeFile(join(root, 'a.js'), '// COMMENTMARK\nconst KEY = "sk-STRINGMARK";\nexport async function pay(order) {\n  await fetch("/api/pay?token=QUERYMARK", { body: "PAYLOADMARK" });\n  await fetch("https://HOSTMARK.example/v1");\n  log("LOGMARK");\n}\n');
    await writeFile(join(root, 'b.py'), '"""DOCMARK"""\nTOKEN = "PYMARK"\ndef go(user):\n    # PYCOMMENTMARK\n    return load("https://PYHOSTMARK.example/" + user)\ndef load(u):\n    return u\n');
    const { facts } = await extractFacts(root), sent = JSON.stringify([...facts.values()]);
    assert.deepEqual(sent.match(/[A-Z]+MARK/gi) ?? [], [], 'nothing but structure');
    assert.ok(!facts.has('NOTES.md'));
    for (const name of ['pay', 'order', 'go', 'user', '/api/pay']) assert.ok(sent.includes(name), name + ' is structure the map needs');
  } finally { await rm(root, { recursive: true, force: true }); }
});
