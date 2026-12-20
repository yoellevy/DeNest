// Engine entry: reads the project on this computer and turns a request into a map. Nothing here writes a map or talks
// to the network; src/map/project.mjs keeps maps, src/read reads code.
import { createHash } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { gunzipSync, gzipSync } from 'node:zlib';
import { safeRelativePath } from '../read/schema.mjs';
import { extractFacts } from '../read/facts.mjs';
import { buildGraph } from './resolve.mjs';
import { chooseEntry, flowMap, overviewMap, fileMap, defaultLabel } from './select.mjs';
import { layoutLogic } from './layout.mjs';
import { graphifyGraph, howToAdd, outdated } from './graphify.mjs';

const fail = (message, status = 422) => { throw Object.assign(Error(message), { status }); };
export const dataFolder = root => join(root, '.denest');
export const correctionsFile = root => join(dataFolder(root), 'corrections.json');

export async function readCorrections(root) {
  let text;
  try { text = await readFile(correctionsFile(root), 'utf8'); } catch { return []; }
  try { return JSON.parse(text).items ?? []; } catch { throw Error('.denest/corrections.json is not valid JSON. Fix or remove it, then try again'); }
}

// The project's functions and what calls what. Reading reuses unchanged files; linking is kept until something changes.
const linked = new Map();
export const forgetProject = root => linked.delete(root);
// One piece of work, such as drawing a map and opening its blocks, reads the project once.
const held = new Map();
export async function withProject(root, work) {
  if (held.has(root)) return work();
  held.set(root, read(root));
  try { return await work(); } finally { held.delete(root); }
}
export const readProject = root => held.get(root) ?? read(root);
async function read(root) {
  const [{ facts, problems }, told] = await Promise.all([extractFacts(root, { cacheFile: join(dataFolder(root), 'cache', 'facts.gz') }), readCorrections(root)]);
  const version = createHash('sha256').update(JSON.stringify([[...facts].map(([path, file]) => [path, file.hash]), told])).digest('hex').slice(0, 32);
  if (linked.get(root)?.version !== version) linked.set(root, { version, graph: await keptGraph(root, version) ?? await link(root, version, facts, told) });
  return { graph: linked.get(root).graph, version, problems };
}

// Linking a large project takes seconds and each command is a new process, so the result is kept on disk for the same
// code, corrections, engine and Node version. Anything unreadable there is simply linked again.
const linkedFile = root => join(dataFolder(root), 'cache', 'linked.gz');
let engineVersion = null;
const linkKey = async version => [version, process.version, engineVersion ??= createHash('sha256').update(await readFile(new URL('./resolve.mjs', import.meta.url))).digest('hex')].join(' ');
async function keptGraph(root, version) {
  try {
    const { key, graph } = deserialize(gunzipSync(await readFile(linkedFile(root))));
    return key === await linkKey(version) ? graph : null;
  } catch { return null; }
}
async function link(root, version, facts, told) {
  const started = performance.now(), graph = buildGraph(facts, told);
  if (performance.now() - started > 250) try {
    const file = linkedFile(root), temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, gzipSync(serialize({ key: await linkKey(version), graph }), { level: 1 }), { mode: 0o600 });
    await rename(temporary, file);
  } catch { /* Only slower next time. */ }
  return graph;
}

// One line on what a map could not see: calls it could not follow and files it does not read.
export function gapText(gaps, problems) {
  const parts = [];
  if (gaps?.unresolved) parts.push(`${gaps.unresolved} call${gaps.unresolved > 1 ? 's' : ''} it could not follow (${gaps.examples.join(', ')}).`);
  parts.push(...(problems?.notes ?? []));
  if (parts.length && gaps?.libraries?.length) parts.push(`It hands work to these libraries: ${gaps.libraries.join(', ')}.`);
  return parts.join(' ');
}

// A file the request names. Never answered with a flow from somewhere else.
async function namedFile(root, intent) {
  for (const [token] of intent.matchAll(/[\w@.-]+(?:[\/\\][\w@.-]+)*\.[A-Za-z]{1,8}\b/g)) {
    const path = token.replaceAll('\\', '/').replace(/^\.\//, ''), there = safeRelativePath(path) && (await stat(join(root, path)).catch(() => null))?.isFile();
    if (there) return path;
    if (/\.mdx?$/i.test(path)) fail(`There is no file ${path} in this project. Give the path from the project folder`);
  }
  return null;
}

// Whether the request names a function of this graph, written as in the code.
const names = (graph, intent) => { const words = new Set(intent.match(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g) ?? []); return [...graph.units.values()].some(unit => unit.kind !== 'class' && (words.has(unit.qname) || (words.has(unit.name) && unit.name.length > 3))); };

// A language DeNest does not read: who calls whom, from Graphify's graph, and the map says that this is all it shows.
async function callsOnly(root, graph, intent, from, version) {
  if (!intent.trim() && !from) fail('Say which function to start from: DeNest does not read this language itself, so it has no overview of it');
  const start = from && graph.units.get(from), entry = start || chooseEntry(graph, intent || String(from).split('::').at(-1));
  if (!entry) fail('No function matches this request. Name a function or a file');
  const result = flowMap(graph, entry.id, { intent });
  const notSeen = `Calls only: this is who calls whom, read by Graphify. DeNest does not read .${graph.languages.join(', .')} files itself, so the order of steps, ifs, loops and data are not shown.` +
    (await outdated(root, graph) ? ' The code changed after Graphify read it: run "graphify update ." with GRAPHIFY_BACKEND=none, then draw the map again.' : '');
  result.graph.notes.push({ id: 'denest-gaps', level: 'root', x: 0, y: -170, width: 360, status: 'open', pointers: [], brief: 'Calls only, read by Graphify', text: notSeen });
  result.graph.engine = { mode: 'flow', source: 'graphify', entry: entry.id, intent: intent.slice(0, 500), factsVersion: version };
  return { graph: result.graph, mode: 'flow', entry: entry.id, notSeen, alternatives: start ? [] : (entry.alternatives ?? []).map(unit => `${unit.qname} (${unit.path}:${unit.start})`),
    summary: `Calls from ${defaultLabel(entry)} (${result.units} functions reached).${from && !start ? ` It starts here because ${String(from).split('::').at(-1)} is no longer in the code.` : ''}` };
}

// A flow from the function the intent names best, or an overview when there is no intent. from: a redraw starts where
// the map started, however its request was worded.
export async function map(root, intent = '', { from = null } = {}) {
  const { graph, version, problems } = await readProject(root), unread = problems.notes.some(note => note.startsWith('Not supported yet'));
  // A Graphify file that cannot be used never stands in the way of code DeNest reads itself.
  const calls = unread ? await graphifyGraph(root).catch(error => { if (!graph.units.size) throw error; return null; }) : null;
  if (calls?.units.size && (!graph.units.size || (from ? calls.units.has(from) : names(calls, intent) && !names(graph, intent)))) return callsOnly(root, calls, intent, from, version);
  const file = from ? null : await namedFile(root, intent), inFile = file ? [...graph.units.values()].filter(unit => unit.path === file && unit.kind !== 'class') : [];
  if (file && !inFile.length && !(calls && [...calls.units.values()].some(unit => unit.path === file)))
    fail(/\.(?:mdx?|markdown|txt|json|ya?ml|toml)$/i.test(file) ? `${file} holds instructions, not code, so DeNest cannot read its steps itself. Read the file, then say what its flow is with: denest draft` : `DeNest cannot read a flow from ${file}${extname(file) ? '' : ' (no extension)'}. Name a function or a code file`);
  if (!graph.units.size) fail([...problems.notes, ...(unread ? [howToAdd] : [])].join(' '));
  if (!intent.trim() && !from) {
    const result = overviewMap(graph);
    result.graph.engine = { mode: 'overview', entry: null, intent: '', factsVersion: version };
    return { graph: result.graph, mode: 'overview', notSeen: problems.notes.join(' '), alternatives: [], summary: `Overview of ${result.units} functions in ${result.graph.nodes.length} areas.` };
  }
  const start = from && graph.units.get(from), calling = unit => (graph.edges.get(unit.id)?.length ?? 0) + (unit.entry ? 5 : 0);
  let entry = start || chooseEntry(graph, intent || String(from).split('::').at(-1));
  // A request for a file starts in that file, unless it also names a function.
  if (inFile.length && entry?.path !== file && !names(graph, intent)) entry = inFile.sort((a, b) => calling(b) - calling(a))[0];
  if (!entry) fail('No function matches this request. Name a function, file, route or tool');
  const result = flowMap(graph, entry.id, { intent }), notSeen = gapText(result.gaps, problems);
  if (notSeen) result.graph.notes.push({ id: 'denest-gaps', level: 'root', x: 0, y: -170, width: 360, status: 'open', pointers: [], brief: result.gaps.unresolved ? `${result.gaps.unresolved} call${result.gaps.unresolved > 1 ? 's' : ''} could not be followed` : 'Some files could not be read', text: 'What DeNest could not see in this flow: ' + notSeen });
  await layoutLogic(result.graph);
  result.graph.engine = { mode: 'flow', entry: entry.id, intent: intent.slice(0, 500), factsVersion: version };
  return { graph: result.graph, mode: 'flow', entry: entry.id, notSeen,
    alternatives: start ? [] : (entry.alternatives ?? []).map(unit => `${unit.qname} (${unit.path}:${unit.start})`),
    summary: `Flow from ${defaultLabel(entry)} (${result.units} functions reached).${from && !start ? ` It starts here because ${String(from).split('::').at(-1)} is no longer in the code.` : ''}` };
}

// The inside of a box: a deeper flow from a function, or the functions of a file. Null when the code is gone.
export async function expand(root, source, { startNode = 0, startEdge = 0 } = {}) {
  const { graph: own } = await readProject(root), options = { startNode, startEdge };
  const graph = source?.unit && !own.units.has(source.unit) ? await graphifyGraph(root) ?? own : own;
  const result = source?.unit && graph.units.has(source.unit) ? flowMap(graph, source.unit, { depth: 1, ...options }) : source?.file ? fileMap(graph, source.file, options) : null;
  if (!result?.graph.nodes.length) return null;
  return layoutLogic(result.graph);
}

// The code behind a block the engine did not make: its code reference (path:line or path), else a function whose name
// matches the label exactly and uniquely. Null when nothing matches; it never guesses beyond that.
export function locate(graph, { ref, label }) {
  const units = [...graph.units.values()];
  const [, path, line] = /^([^:]+?)(?::(\d+))?(?:-\d+)?$/.exec(String(ref ?? '').trim()) ?? [];
  if (path) {
    // Written from the project folder, or from a folder above or below it: the one file whose path ends the same way.
    const clean = path.replaceAll('\\', '/').replace(/^(?:\.?\/)+/, ''), paths = new Set(units.map(unit => unit.path));
    const alike = paths.has(clean) ? [clean] : [...paths].filter(item => item.endsWith('/' + clean) || clean.endsWith('/' + item));
    const longest = Math.max(0, ...alike.map(item => item.length)), file = alike.length === 1 ? alike[0] : clean.length > longest ? alike.find(item => item.length === longest) : null;
    const inFile = units.filter(unit => unit.path === file && unit.kind !== 'class');
    const at = line && inFile.filter(unit => unit.start <= Number(line) && unit.end >= Number(line)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    if (at) return { unit: at.id };
    if (inFile.length) return { file };
  }
  const name = String(label ?? '').trim(), named = name ? units.filter(unit => unit.qname === name || unit.name === name) : [];
  return named.length === 1 ? { unit: named[0].id } : null;
}

export { refresh } from './project.mjs';
