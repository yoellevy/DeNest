import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFacts } from '../src/read/facts.mjs';
import { buildGraph } from '../src/map/resolve.mjs';
import { flowMap } from '../src/map/select.mjs';
import { validateGraph } from '../src/canvas/graph.js';

// Writes a project, reads it as the local reader does and builds the graph from the facts as they are saved.
async function project(files, run) {
  const root = await mkdtemp(join(tmpdir(), 'denest-ts-'));
  const write = async (path, text) => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text); };
  const read = async options => {
    const result = await extractFacts(root, options);
    assert.deepEqual(result.warnings, [], 'every file parses');
    const saved = JSON.parse(JSON.stringify([...result.facts.values()]));
    const graph = buildGraph(new Map(saved.map(item => [item.path, item])));
    return { ...result, graph, edge: (from, to) => graph.edges.get(from)?.find(item => item.to === to), targets: from => (graph.edges.get(from) ?? []).map(item => item.to).sort() };
  };
  try { for (const [path, text] of Object.entries(files)) await write(path, text); await run({ root, write, read }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('TypeScript: typed constructors, annotations, return types, enums, overloads and generics', () => project({
  'src/store.ts': `export interface Job { id: string }\nexport type Id = string;\nexport enum Phase { A = 'a' }
export class Store<T extends Job = Job> {
  private items: Map<string, T> = new Map();
  save(job: T): void;
  save(job: T, again?: boolean): void { this.items.set(job.id, job!); }
  load(id: Id): T | undefined { return this.items.get(id) as T; }
}
export function openStore(): Promise<Store> { return Promise.resolve(new Store()); }
export const shared = new Store();\n`,
  'src/fields.ts': `import { Store } from './store';\nclass Root { constructor(x: number) {} stop() {} static make() { return new Leaf(); } }
export class Leaf extends Root {\n  store = new Store(); #hidden = 1;\n  constructor() { super(1); }\n  onMove = (x: number) => { this.store.load('a'); };\n  stop() { super.stop(); this.onMove(1); Root.make(); }\n}\n`,
  'src/jobs.ts': `import type { Job } from './store.js';\nimport { Store, openStore, shared } from './store.js';
export abstract class Base { abstract run(): void; protected note(x: string) { return x satisfies string; } }
export class Jobs extends Base {
  backup?: Store;
  constructor(private readonly store: Store, public name = 'x') { super(); }
  run(): void { this.store.save({ id: this.name } as Job); this.note('a'); this.backup?.load('a'); }
}
export async function reopen(id: string) { const store = await openStore(); return store.load(id); }
export function keep(store: Store | null, job: Job) { store!.save(job); }
export const quick = (job: Job): void => shared.save(job);\n`,
  'types.d.ts': 'declare module "x" { export function y(): void; }\ndeclare const z: number;\n',
}, async ({ read }) => {
  const { targets, problems } = await read();
  assert.deepEqual(problems.notes, []);
  assert.deepEqual(targets('src/jobs.ts::Jobs.run'), ['src/jobs.ts::Base.note', 'src/store.ts::Store.load', 'src/store.ts::Store.save']);
  assert.deepEqual(targets('src/fields.ts::Leaf.onMove'), ['src/store.ts::Store.load'], 'a function kept in a class field, on an object kept in another');
  assert.deepEqual(targets('src/fields.ts::Leaf.stop'), ['src/fields.ts::Leaf.onMove', 'src/fields.ts::Root.make', 'src/fields.ts::Root.stop']);
  assert.deepEqual(targets('src/fields.ts::Leaf.constructor'), ['src/fields.ts::Root.constructor']);
  assert.deepEqual(targets('src/jobs.ts::reopen'), ['src/store.ts::Store.load', 'src/store.ts::openStore']);
  assert.deepEqual(targets('src/jobs.ts::keep'), ['src/store.ts::Store.save']);
  assert.deepEqual(targets('src/jobs.ts::quick'), ['src/store.ts::Store.save']);
}));

test('names of browser, library and parent objects are not linked to project functions that happen to share them', () => project({
  'src/trail.ts': `export class Trail { strokeAll() {} }\nexport function strokeAll() {}\nexport function render() {}\nexport function onDone() {}\nexport class Board { paint() {} }\n`,
  'src/helper.test.ts': `export function onlyInTests() {}\n`,
  'src/draw.tsx': `import { render } from 'some-library';\nimport * as lib from 'other-library';\nimport { strokeAll as local, Board } from './trail';\nimport type { Shape } from './shapes';
interface Props { board: Board; context: CanvasRenderingContext2D }
export function plain(context: CanvasRenderingContext2D) { context.strokeAll(); }
export function Draw({ board, context }: Props) { board.paint(); context.strokeAll(); return null; }
export function libraries() { render(); lib.onDone(); }
export class Old { run() { this.props.onDone(); this.helper.onlyInTests(); } }
export function unsure(shape: Shape, thing: any) { thing.onDone(); }\n`,
}, async ({ read }) => {
  const { targets, edge } = await read();
  assert.deepEqual(targets('src/draw.tsx::plain'), []);
  assert.deepEqual(targets('src/draw.tsx::Draw'), ['src/trail.ts::Board.paint'], 'the type of a component property is followed');
  assert.equal(edge('src/draw.tsx::Draw', 'src/trail.ts::Board.paint').confidence, 'proven');
  assert.deepEqual(targets('src/draw.tsx::libraries'), []);
  assert.deepEqual(targets('src/draw.tsx::Old.run'), []);
  assert.equal(edge('src/draw.tsx::unsure', 'src/trail.ts::onDone').confidence, 'likely', 'nothing known: still offered as likely');
}));

test('imports through tsconfig aliases, index files that pass names on, and packages of the same repository', () => project({
  'tsconfig.json': '{ // a comment with "quotes"\n "files": [], "references": [{ "path": "./tsconfig.app.json" }], }',
  'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", /* https://x */ "paths": { "@/*": ["missing/*", "./src/*"], "~lib": ["src/lib/index.ts"], }, }, }',
  'package.json': '{ "name": "app", "imports": { "#tools/*": "./src/tools/*.ts" } }',
  'packages/ui/package.json': '{ "name": "@acme/ui", "main": "dist/index.js", "exports": { ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" }, "./button": "./src/button.ts" } }',
  'packages/ui/src/index.ts': `export * from './panel';\n`,
  'packages/ui/src/panel.ts': `export function openPanel() {}\n`,
  'packages/ui/src/button.ts': `export function press() {}\n`,
  'src/lib/index.ts': `export * from './math';\nexport { default as greet } from './greet';\nexport * as text from './text';\nimport { inner } from './text';\nexport { inner as renamed };\n`,
  'src/lib/math.ts': `export const add = (a: number, b: number) => a + b;\n`,
  'src/lib/greet.ts': `export default function hello() {}\n`,
  'src/lib/text.ts': `export function inner() {}\nexport function upper() {}\n`,
  'src/lib/deep/up.ts': `import { add } from '~lib';\nimport { greet } from '..';\nimport { text } from '../';\nexport function up() { add(1, 2); greet(); text.upper(); }\n`,
  'src/lib/side.ts': `import { add } from '@/lib';\nexport function side() { add(1, 2); }\n`,
  'src/tools/log.ts': `export function logLine() {}\n`,
  'src/main.ts': `import { add, greet, text, renamed } from '~lib';\nimport { upper } from '@/lib/text';\nimport { openPanel } from '@acme/ui';\nimport { press } from '@acme/ui/button';\nimport { logLine } from '#tools/log';\nimport { readFile } from 'node:fs';\nimport React from 'react';
export function all() { add(1, 2); greet(); text.inner(); openPanel(); press(); logLine(); readFile('x'); React.version(); }
export function two() { upper(); renamed(); }\n`,
}, async ({ read, write, root }) => {
  const cacheFile = join(root, '.denest', 'facts.gz'), { targets } = await read({ cacheFile });
  assert.deepEqual(targets('src/main.ts::all'), ['packages/ui/src/button.ts::press', 'packages/ui/src/panel.ts::openPanel', 'src/lib/greet.ts::hello', 'src/lib/math.ts::add', 'src/lib/text.ts::inner', 'src/tools/log.ts::logLine']);
  assert.deepEqual(targets('src/main.ts::two'), ['src/lib/text.ts::inner', 'src/lib/text.ts::upper']);
  assert.deepEqual(targets('src/lib/deep/up.ts::up'), ['src/lib/greet.ts::hello', 'src/lib/math.ts::add', 'src/lib/text.ts::upper'], 'the index file of a folder above');
  assert.deepEqual(targets('src/lib/side.ts::side'), ['src/lib/math.ts::add'], 'the index file of its own folder');
  assert.equal((await read({ cacheFile })).read, 0, 'nothing changed, nothing read again');
  // Moving the alias moves the import, though main.ts itself did not change.
  await write('other/lib/text.ts', 'export function upper() {}\n');
  await write('tsconfig.app.json', '{ "compilerOptions": { "paths": { "@/*": ["./other/*"], "~lib": ["./src/lib/index.ts"] } } }');
  assert.ok((await read({ cacheFile })).edge('src/main.ts::two', 'other/lib/text.ts::upper'));
}));

test('React: components are calls, plain elements are not, handlers run on the event, lazy pages are imports', () => project({
  'src/Card.tsx': `import { memo, forwardRef } from 'react';\nexport const Card = memo(forwardRef<HTMLDivElement, { onSave: () => void }>(({ onSave, children }, ref) => <div ref={ref} onClick={onSave}>{children}</div>));\n`,
  'src/api.ts': `export async function saveJob(id: string) { await fetch(\`/api/jobs/\${id}\`, { method: 'POST' }); }\nexport function onSave() {}\nexport function setOpen() {}\n`,
  'src/Settings.tsx': `export default function Settings() { return <p>Settings</p>; }\n`,
  'src/Old.jsx': `export const Old = () => <b>old</b>;\n`,
  'src/plain.js': `export function Plain() { return <i>jsx in js</i>; }\n`,
  'src/Page.tsx': `import { lazy, useState, useCallback, useEffect } from 'react';
import { Card } from './Card';\nimport { saveJob, setOpen as other } from './api';\nimport { Old } from './Old';\nimport { Plain } from './plain';\nimport * as Icons from './icons';
const Settings = lazy(() => import('./Settings'));
function useJobs() { const [jobs, setJobs] = useState<string[]>([]); useEffect(() => { setJobs([]); }, []); return jobs; }
export function Page({ id, editable }: { id: string; editable?: boolean }) {
  const jobs = useJobs();
  const [open, setOpen] = useState(false);
  const save = useCallback(async () => { await saveJob(id); setOpen(true); }, [id]);
  return <><Card onSave={save} title="TEXTMARK secret"><h1>PROSEMARK</h1>{editable ? <Settings /> : <Old />}</Card>
    {jobs.map(job => <Icons.Star key={job} />)}<button onClick={() => saveJob('x')}>Go</button><Plain /></>;
}\n`,
  'src/icons.tsx': `export function Star() { return <svg />; }\n`,
  'app/(main)/api/jobs/[id]/route.ts': `export async function POST(request: Request) { return Response.json(await request.json()); }\n`,
}, async ({ read }) => {
  const { targets, edge, graph, facts } = await read();
  const page = targets('src/Page.tsx::Page');
  for (const to of ['src/Card.tsx::Card', 'src/Settings.tsx::Settings', 'src/Old.jsx::Old', 'src/plain.js::Plain', 'src/icons.tsx::Star', 'src/Page.tsx::useJobs', 'src/Page.tsx::Page.save', 'src/Page.tsx::Page.onClick'])
    assert.ok(page.includes(to), to + ' in ' + page);
  assert.equal(edge('src/Page.tsx::Page', 'src/Page.tsx::Page.save').rule, 'event');
  assert.equal(edge('src/Page.tsx::Page', 'src/Page.tsx::Page.save').label, 'on save');
  assert.deepEqual(targets('src/Page.tsx::Page.save'), ['src/api.ts::saveJob'], 'setOpen is React state, not the function of that name in api.ts');
  assert.deepEqual(targets('src/Card.tsx::Card'), [], 'onSave is a property, not the function of that name in api.ts');
  const route = 'app/(main)/api/jobs/[id]/route.ts::route POST /api/jobs/*';
  assert.equal(edge('src/api.ts::saveJob', route)?.rule, 'http', [...graph.units.keys()].join('\n'));
  assert.deepEqual(JSON.stringify([...facts.values()]).match(/[A-Z]+MARK/g) ?? [], [], 'texts on the page stay here');
  const map = flowMap(graph, 'src/Page.tsx::Page', {});
  assert.ok(validateGraph({ id: 'v1', ...map.graph }).ok);
}));
