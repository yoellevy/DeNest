// Maps of instructions: skills, prompts, agent and plugin files. Prose cannot be read exactly like code, so here the
// agent says what the steps are, and every block and frame must quote the line it comes from. DeNest checks the quotes,
// marks the map as read by the agent, and opens a block into the exact code map where the instructions run code.
import { createHash } from 'node:crypto';
import { nextId, validateGraph } from '../canvas/graph.js';
import { boundedRead } from '../read/scanner.mjs';
import { crosses } from './carry.mjs';
import { layoutLogic } from './layout.mjs';
import { readProject } from './index.mjs';
import { fail } from './maps.mjs';
import { exactUnit } from './units.mjs';

export const isInstructions = path => /\.(?:mdx?|markdown|txt|json|ya?ml|toml)$/i.test(path);
const plain = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const kinds = new Set(['step', 'input', 'result']), frameKinds = new Set(['loop', 'branch', 'path', 'together', 'try', 'plain']);

async function readers(root) {
  const files = new Map();
  return async path => {
    if (!files.has(path)) files.set(path, (await boundedRead(root, path).catch(() => fail(`DeNest cannot read ${path}. Give the path from the project folder`))).split(/\r?\n/));
    return files.get(path);
  };
}
// The exact sources a draft was read from, so a change can be told.
export async function sourcesVersion(root, sources) {
  const read = await readers(root), hash = createHash('sha256');
  for (const path of [...sources].sort()) hash.update(path + '\0' + (await read(path).catch(() => ['gone'])).join('\n') + '\0');
  return hash.digest('hex').slice(0, 32);
}

const word = (value, what, max) => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, max) : fail(`${what} must be text`);

// at: path:line or path:from-to. The quote must stand there, whatever its capitals, marks and line breaks.
async function checkedPlace(read, item, what) {
  const [, path, from, to] = /^(.+?):(\d+)(?:-(\d+))?$/.exec(String(item.at ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')) ?? [];
  if (!path) fail(`${what} needs "at": the path:line it comes from`);
  if (!isInstructions(path)) fail(`${what}: ${path} is not an instruction file. DeNest reads code itself: use denest map, or "runs" for the code a step starts`);
  const lines = await read(path), first = Number(from), last = Math.min(Number(to ?? from), first + 40), quote = word(item.quote, `${what}: the quote`, 200);
  if (first < 1 || first > lines.length) fail(`${what}: ${path} has only ${lines.length} lines`);
  if (plain(quote).length < 4) fail(`${what}: quote a few words from the line`);
  if (!` ${plain(lines.slice(first - 1, last).join(' '))} `.includes(` ${plain(quote)} `)) fail(`${what}: "${quote}" does not stand at ${path}:${first}${last > first ? '-' + last : ''}. Quote the file's own words, or leave this out`);
  return { path, ref: `${path}:${first}`, quote };
}

// What a step runs in this project: a function (Class.method, path:line) or a script file.
async function codeOf(root, runs, what) {
  const { graph } = await readProject(root), path = String(runs).replaceAll('\\', '/').replace(/^\.\//, ''), inFile = [...graph.units.values()].filter(unit => unit.path === path);
  if (!inFile.length) return exactUnit(graph, word(runs, `${what}: "runs"`, 300));
  return inFile.find(unit => unit.name === 'main') ?? inFile.find(unit => unit.kind === 'module') ?? fail(`${what}: ${path} has no main part that runs by itself. Name the function it starts (${inFile.filter(unit => unit.kind !== 'class').slice(0, 6).map(unit => unit.qname).join(', ')}), or leave "runs" out`);
}

export async function draftGraph(root, { title, blocks, arrows = [], frames = [], ...rest }) {
  if (Object.keys(rest).length) fail(`Unknown: ${Object.keys(rest).join(', ')}. Use title, blocks, arrows and frames`);
  if (!Array.isArray(blocks) || blocks.length < 2) fail('A map needs at least two blocks');
  if (blocks.length > 30) fail('Keep a map to 30 blocks: one flow, only the relevant steps');
  const read = await readers(root), nodes = [], edges = [], groups = [], sources = new Set(), taken = new Set();
  for (const block of blocks) {
    const id = /^[a-z][a-z0-9_-]{0,30}$/i.test(block.id ?? '') ? block.id : fail('Each block needs an "id" of letters and digits, such as read_diff'), what = `Block ${id}`;
    if (taken.has(id)) fail(`Two blocks are called ${id}`);
    taken.add(id);
    const kind = block.kind ?? 'step';
    if (!kinds.has(kind)) fail(`${what}: kind is step, input or result`);
    const { path, ref, quote } = await checkedPlace(read, block, what), unit = block.runs ? await codeOf(root, block.runs, what) : null;
    sources.add(path);
    nodes.push({ id, kind, key: 'draft:' + id, label: word(block.name, `${what}: the name`, 60), desc: block.desc ? word(block.desc, `${what}: the description`, 300) : '', ref, quote, drafted: true,
      ...(block.when ? { when: word(block.when, `${what}: the condition`, 60) } : {}), ...(unit ? { room: unit.id, engine: { unit: unit.id }, runs: `${unit.path}:${unit.start}` } : {}) });
  }
  for (const { from, to, label = '' } of arrows) {
    for (const end of [from, to]) if (!nodes.some(n => n.id === end)) fail(`An arrow names ${end}, which is not a block`);
    if (from === to) fail(`An arrow goes from ${from} to itself. Use a loop frame for steps that repeat`);
    if (edges.some(e => e.from === from && e.to === to)) continue;
    const id = nextId('e', taken); taken.add(id);
    edges.push({ id, from, to, label: String(label).replace(/\s+/g, ' ').trim().slice(0, 60), kind: 'data' });
  }
  for (const frame of frames) {
    const label = word(frame.name, 'The name of a frame', 60), what = `Frame "${label}"`, members = [...new Set(frame.blocks ?? [])];
    if (!frameKinds.has(frame.kind)) fail(`${what}: kind is ${[...frameKinds].join(', ')}`);
    const strange = members.find(key => !nodes.some(n => n.id === key));
    if (strange || !members.length) fail(`${what}: ${strange ?? 'no block'} is not a block of this map`);
    const { path, ref, quote } = await checkedPlace(read, frame, what);
    sources.add(path);
    const cut = groups.find(g => crosses(g.members, members));
    if (cut) fail(`${what} would cut through "${cut.label}". Keep a frame fully inside or around another`);
    const id = nextId('g', taken); taken.add(id);
    groups.push({ id, kind: frame.kind, key: `draft:${frame.kind}:${label}`, label, members, ref, quote, ...(frame.desc ? { desc: word(frame.desc, `${what}: the description`, 300) } : {}) });
  }
  const lone = nodes.find(n => !edges.some(e => e.from === n.id || e.to === n.id));
  if (lone) fail(`Block ${lone.id} is joined to nothing. Give it an arrow, or leave it out`);
  for (const n of nodes) { n.ins = [...new Set(edges.filter(e => e.to === n.id).map(e => e.label))]; n.outs = [...new Set(edges.filter(e => e.from === n.id).map(e => e.label))]; }
  const files = [...sources];
  const graph = { parent: null, nodes: [], edges: [], groups: [], subgraphs: {}, defaultLayer: 'logic', layers: { logic: { nodes, edges, groups } },
    notes: [{ id: 'denest-gaps', level: 'root', x: 0, y: -170, width: 360, status: 'open', pointers: [], brief: 'From instructions, read by your agent',
      text: `Your agent read this flow from ${files.join(', ')}. DeNest checked that every block and frame quotes the file. The order, arrows and grouping are the agent's reading, not checked the way code is, and an agent following these instructions may still choose otherwise.` }],
    engine: { mode: 'draft', entry: null, intent: '', sources: files, factsVersion: await sourcesVersion(root, files) } };
  await layoutLogic(graph);
  const check = validateGraph({ ...graph, id: 'check' });
  if (!check.ok) fail('That would make an invalid map: ' + check.errors[0]);
  return { graph, title: title ? word(title, 'The title', 60) : files[0].split('/').slice(-2).join('/') };
}

// After the file changed: each block and frame finds its line again, or is marked as no longer there. Nothing new is
// added: new steps need the agent to read the file again.
export async function recheckDraft(root, graph) {
  const read = await readers(root), gone = [], next = structuredClone(graph), logic = next.layers.logic;
  for (const item of [...logic.nodes, ...logic.groups].filter(entry => entry.quote)) {
    const path = item.ref.replace(/:\d+$/, ''), was = Number(/:(\d+)$/.exec(item.ref)[1]), quote = plain(item.quote);
    const lines = await read(path).catch(() => []), at = lines.map((_, i) => i).filter(i => ` ${plain(lines.slice(i, i + 3).join(' '))} `.includes(` ${quote} `) && !` ${plain(lines.slice(i + 1, i + 3).join(' '))} `.includes(` ${quote} `));
    if (at.length) { item.ref = `${path}:${at.sort((a, b) => Math.abs(a + 1 - was) - Math.abs(b + 1 - was))[0] + 1}`; delete item.stale; }
    else { item.stale = true; gone.push(item.label); }
  }
  next.engine = { ...next.engine, factsVersion: await sourcesVersion(root, next.engine.sources) };
  return { graph: next, gone };
}
