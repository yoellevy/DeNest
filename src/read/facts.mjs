// Local reader: turns files into compact structural facts. It never sends code and contains no graph logic;
// the DeNest server resolves the facts into flows.
import { lstat, readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { AdapterRegistry, shapeIds } from './adapters.mjs';
import { listFiles, boundedRead } from './scanner.mjs';
import { moduleResolver } from './module-paths.mjs';
import { hash } from './schema.mjs';

export const factsFormat = 12;
const operationKinds = new Set(['branch','loop','return','await','writes','checks']);
const skippedKinds = new Set(['artifact','directory','operation']);

// One file as compact arrays:
//   symbols: [kind, name, parentIndex(-1 = file), startLine, endLine]
//   refs:    [kind, fromIndex(-1 = file), target(name or symbol index), line, extra?]
//   route refs: ['route', from, pattern, startLine, endLine, handlerIndex(-1 if none)]
//   handles refs: ['handles', from, name, line, callbackIndex]
//   operations: ['op', from, 'branch job.status', line]
export function compactFile(meta, { entities, relations, shapes }) {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const index = new Map(), symbols = [];
  for (const entity of entities) {
    if (skippedKinds.has(entity.kind)) continue;
    index.set(entity.id, symbols.length);
    symbols.push([entity.kind, entity.name, -1, entity.range?.startLine ?? 0, entity.range?.endLine ?? 0]);
  }
  const owner = id => {
    let entity = byId.get(id);
    while (entity && !index.has(entity.id)) entity = byId.get(entity.parentId);
    return entity ? index.get(entity.id) : -1;
  };
  for (const entity of entities) if (index.has(entity.id)) symbols[index.get(entity.id)][2] = owner(entity.parentId);
  const refs = [], refOf = new Map();
  for (const relation of relations) {
    const from = owner(relation.from), line = relation.range?.startLine ?? 0;
    if (relation.kind === 'contains') continue;
    if (operationKinds.has(relation.kind)) {
      const name = byId.get(relation.to)?.name;
      if (name) refs.push(['op', from, name, line]);
      continue;
    }
    if (relation.kind === 'route') {
      refs.push(['route', from, relation.targetName, line, relation.range?.endLine ?? line, relation.to && index.has(relation.to) ? index.get(relation.to) : -1]);
      continue;
    }
    if (relation.kind === 'exports') {
      if (relation.to && index.has(relation.to)) refs.push(['exports', from, index.get(relation.to), line, relation.targetName]);
      continue;
    }
    if (relation.kind === 'handles') {
      if (relation.to && index.has(relation.to)) refs.push(['handles', from, relation.targetName, line, index.get(relation.to)]);
      continue;
    }
    const target = relation.to && index.has(relation.to) ? index.get(relation.to) : relation.targetName ?? null;
    if (target === null) continue;
    const ref = [relation.kind, from, target, line];
    if (relation.extra !== undefined) ref.push(relation.extra);
    refOf.set(relation.id, refs.length);
    refs.push(ref);
  }
  // Each function's shape, keyed by its symbol, with calls as indexes into refs.
  const shaped = {};
  for (const [entityId, shape] of shapes ?? []) {
    if (!index.has(entityId)) continue;
    const tree = shapeIds(shape, id => refOf.get(id));
    if (tree.length) shaped[index.get(entityId)] = tree;
  }
  return { ...meta, symbols, refs, ...(Object.keys(shaped).length ? { shapes: shaped } : {}) };
}

function language(path) {
  const extension = extname(path).slice(1).toLowerCase();
  return { mjs: 'js', cjs: 'js', js: 'js', jsx: 'jsx', ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'tsx', py: 'python', gd: 'gdscript', md: 'markdown', mdx: 'markdown' }[extension] ?? (extension || 'text');
}

// Reads the workspace, reusing cached facts for files whose size and modification time are unchanged.
export async function extractFacts(root, { cacheFile, registry = new AdapterRegistry(), maxFiles = 5000 } = {}) {
  let cache = { format: factsFormat, files: {} };
  if (cacheFile) {
    try {
      const saved = JSON.parse(gunzipSync(await readFile(cacheFile)).toString('utf8'));
      if (saved.format === factsFormat && saved.files && typeof saved.files === 'object') cache = saved;
    } catch { /* A missing or unreadable cache means a full local scan. */ }
  }
  const started = performance.now(), files = new Map(), warnings = [], pending = [];
  let read = 0;
  const paths = await listFiles(root, { maxFiles }), modules = await moduleResolver(root, paths);
  for (const path of paths) {
    // Documents are prose, not structure: never read, so not even their headings leave the computer.
    if (/\.mdx?$/i.test(path)) continue;
    let info;
    try { info = await lstat(join(root, ...path.split('/'))); } catch { continue; }
    const cached = cache.files[path];
    // JavaScript and TypeScript files are read again when the settings that say where imports lead change.
    const sig = /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) ? modules.signature : '';
    // A file skipped because its parser was missing is tried again; everything else unchanged is reused.
    if (cached && !cached.unread && (cached.sig ?? '') === sig && cached.size === info.size && cached.mtimeMs === info.mtimeMs) { files.set(path, cached); continue; }
    let text;
    try { text = await boundedRead(root, path); } catch { warnings.push({ path, code: 'skipped' }); continue; }
    read++;
    // The format is part of the hash, so a reader upgrade re-sends files whose facts it now reads differently.
    const fileHash = hash(factsFormat + ':' + (sig ? sig + ':' : '') + text);
    if (cached?.facts.hash === fileHash) { files.set(path, { ...cached, size: info.size, mtimeMs: info.mtimeMs }); continue; }
    pending.push({ path, info, text, sig, fileHash, adapter: registry.find(path) });
  }
  // Adapters that run an external parser read all their files in one go.
  for (const adapter of new Set(pending.map(item => item.adapter).filter(item => item?.prepare))) {
    await adapter.prepare(pending.filter(item => item.adapter === adapter && item.text.length / Math.max(1, item.text.split('\n').length) <= 400));
  }
  for (const { path, info, text, sig, fileHash, adapter } of pending) {
    const meta = { path, hash: fileHash, lines: text.split('\n').length, lang: language(path) };
    let facts = { ...meta, status: 'uninterpreted' }, unread = false;
    // Minified or bundled third-party files (very long lines) are not the project's own logic.
    const minified = text.length / Math.max(1, meta.lines) > 400;
    if (adapter && !minified) {
      try { facts = { ...compactFile(meta, adapter.extract({ path, text, artifactId: 'file', resolve: specifier => modules.resolve(path, specifier) })), status: 'indexed' }; }
      catch {
        // Its own hash, so the server gets the real facts once the parser is there.
        unread = !!adapter.missing;
        facts = { ...meta, ...(unread ? { hash: hash(fileHash + ':unread') } : {}), status: 'error' };
        warnings.push({ path, code: unread ? 'python_missing' : 'adapter_failed' });
      }
    }
    files.set(path, { size: info.size, mtimeMs: info.mtimeMs, facts, ...(sig ? { sig } : {}), ...(unread ? { unread } : {}) });
  }
  // Nothing new to keep: the file there is the same.
  if (cacheFile && (read || files.size !== Object.keys(cache.files).length)) {
    await mkdir(join(cacheFile, '..'), { recursive: true, mode: 0o700 });
    const temporary = `${cacheFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, gzipSync(JSON.stringify({ format: factsFormat, files: Object.fromEntries(files) })), { mode: 0o600 });
    await rename(temporary, cacheFile);
  }
  const problems = readProblems(new Map([...files].map(([path, entry]) => [path, { ...entry.facts, missing: !!entry.unread }])));
  return { facts: new Map([...files].map(([path, entry]) => [path, entry.facts])), read, warnings, problems,
    elapsedMs: Math.round(performance.now() - started) };
}

const readable = /^(?:js|jsx|ts|tsx|python|gdscript)$/;
const languageNames = { vue: 'Vue', svelte: 'Svelte', ipynb: 'Jupyter notebook', java: 'Java', go: 'Go', rs: 'Rust',
  c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', cs: 'C#', kt: 'Kotlin', swift: 'Swift', rb: 'Ruby', php: 'PHP', scala: 'Scala', dart: 'Dart', lua: 'Lua', r: 'R', jl: 'Julia' };

// What the reader could not read here, in words a developer can act on. blocking: there is nothing to map at all.
export function readProblems(facts) {
  const counts = {}, files = [...facts.values()];
  let read = 0, python = 0, failed = 0;
  for (const file of files) {
    if (readable.test(file.lang)) {
      if (file.status === 'indexed') read++;
      else if (file.lang === 'python' && file.missing) python++;
      else if (file.status === 'error') failed++;
    } else if (languageNames[file.lang]) counts[languageNames[file.lang]] = (counts[languageNames[file.lang]] ?? 0) + 1;
  }
  const plural = (n, what) => `${n} ${what} file${n === 1 ? '' : 's'}`;
  const others = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => plural(n, name)).join(', ');
  const notes = [
    python ? `Python 3 was not found on this computer, so ${plural(python, 'Python')} could not be read. DeNest uses it only to parse .py files and never runs them. Install Python 3 from python.org, restart your coding agent, then ask again.` : '',
    others ? `Not supported yet: ${others}. DeNest reads Python, JavaScript and TypeScript (with React), and partly Godot GDScript.` : '',
    failed ? `${plural(failed, 'code')} could not be parsed (a syntax error).` : '',
  ].filter(Boolean);
  const blocking = !read;
  if (blocking && !notes.length) notes.push('No code was found in this folder. DeNest reads Python, JavaScript and TypeScript (with React), and partly Godot GDScript. Open the folder that holds your code and ask again.');
  return { blocking, notes };
}
