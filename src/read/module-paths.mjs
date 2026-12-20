// Where an import that is not a relative path leads inside the project: tsconfig/jsconfig path aliases and baseUrl,
// packages of the same repository, package.json "imports", and the usual '@/' root. Settings are read here and stay here:
// only the resulting project path becomes a fact.
// Ported to JavaScript and changed from Graphify (graphify/extractors/resolution.py), Copyright 2026 Safi Shamsi and the
// Graphify contributors, Apache License 2.0; see graphify.NOTICE.
import { posix } from 'node:path';
import { boundedRead } from './scanner.mjs';
import { hash } from './schema.mjs';

const sourceEnds = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs'];
const join = (...parts) => { const path = posix.normalize(posix.join(...parts)); return path === './' || path === '' ? '.' : path.replace(/\/$/, ''); };
const inside = path => path !== '..' && !path.startsWith('../') && !path.startsWith('/');

// tsconfig files allow comments and trailing commas. Texts are kept whole, so '//' inside one is not a comment.
function parseConfig(text) {
  try { return JSON.parse(text); } catch { /* Comments: try again without them. */ }
  const plain = text.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, part => part.startsWith('"') ? part : '');
  try { return JSON.parse(plain.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, part => part === ',' ? '' : part)); } catch { return null; }
}

// How well an alias pattern fits: an exact name first, then the longest text before '*', then a plain folder name.
function matchAlias(specifier, pattern) {
  if (pattern.includes('*')) {
    const [before, after, more] = pattern.split('*');
    if (more !== undefined || !specifier.startsWith(before) || !specifier.endsWith(after) || specifier.length < before.length + after.length) return null;
    return { rank: [1, -before.length], rest: specifier.slice(before.length, specifier.length - after.length) };
  }
  if (specifier === pattern) return { rank: [0, 0], rest: '' };
  const folder = pattern.replace(/\/+$/, '');
  return folder && specifier.startsWith(folder + '/') ? { rank: [2, -folder.length], rest: specifier.slice(folder.length + 1), folder: true } : null;
}
function aliasTargets(specifier, aliases) {
  let best = null;
  for (const [pattern, targets] of Object.entries(aliases)) {
    const match = matchAlias(specifier, pattern);
    if (match && (!best || match.rank[0] < best.rank[0] || match.rank[0] === best.rank[0] && match.rank[1] < best.rank[1])) best = { ...match, targets };
  }
  return best ? best.targets.map(target => best.folder ? join(target, best.rest) : target.replace('*', () => best.rest)) : [];
}

// The file an entry of package.json "exports" or "imports" names, whatever condition it is listed under.
function entryPath(value) {
  if (typeof value === 'string') return value.startsWith('./') ? value : null;
  if (Array.isArray(value)) return value.map(entryPath).find(Boolean) ?? null;
  if (value && typeof value === 'object') for (const key of ['source', 'import', 'module', 'default', 'require', 'node', 'browser', 'types']) { const found = entryPath(value[key]); if (found) return found; }
  return null;
}
const entryMap = value => Object.fromEntries(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).map(([key, item]) => [key, [entryPath(item)].filter(Boolean)]).filter(([, item]) => item.length));

export async function moduleResolver(root, paths) {
  const files = new Set(paths), read = async path => { try { return parseConfig(await boundedRead(root, path)); } catch { return null; } };
  const exists = base => sourceEnds.some(end => files.has(base + end)) || /\.[cm]?jsx?$/.test(base) && files.has(base.replace(/js(x?)$/, 'ts$1'));

  async function aliasesOf(path, seen = new Set()) {
    if (seen.has(path)) return {};
    seen.add(path);
    const config = await read(path), dir = posix.dirname(path);
    if (!config || typeof config !== 'object') return {};
    let aliases = {}, baseUrl;
    const merge = found => { aliases = { ...aliases, ...found.aliases }; baseUrl = found.baseUrl ?? baseUrl; };
    for (const parent of [config.extends].flat()) {
      if (typeof parent !== 'string' || !parent.startsWith('.')) continue; // A shared config from a package is not in the project.
      const file = join(dir, parent);
      merge(await aliasesOf([file, file + '.json', file + '/tsconfig.json'].find(item => files.has(item)) ?? file, seen));
    }
    // A solution file only lists the real configs (tsconfig.app.json …), which hold the paths.
    for (const reference of Array.isArray(config.references) ? config.references : []) {
      if (typeof reference?.path !== 'string') continue;
      const file = join(dir, reference.path), found = [file, file + '.json', file + '/tsconfig.json'].find(item => files.has(item));
      if (found) { const { aliases: more } = await aliasesOf(found, seen); aliases = { ...more, ...aliases }; }
    }
    const options = config.compilerOptions ?? {};
    if (typeof options.baseUrl === 'string') baseUrl = join(dir, options.baseUrl);
    for (const [alias, targets] of Object.entries(options.paths ?? {})) {
      const list = (Array.isArray(targets) ? targets : []).filter(item => typeof item === 'string' && item).map(item => join(baseUrl ?? dir, item));
      if (list.length) aliases[alias] = list;
    }
    return { aliases, baseUrl };
  }

  const configs = new Map(), packages = new Map(), named = new Map();
  for (const path of paths) {
    const name = posix.basename(path), dir = posix.dirname(path);
    // tsconfig.json wins over jsconfig.json in the same folder.
    if (name === 'tsconfig.json' || name === 'jsconfig.json' && !files.has(join(dir, 'tsconfig.json'))) configs.set(dir, await aliasesOf(path));
    if (name === 'package.json') {
      const data = await read(path);
      if (!data || typeof data !== 'object') continue;
      const exported = typeof data.exports === 'string' || Array.isArray(data.exports) || data.exports && !Object.keys(data.exports).some(key => key.startsWith('.')) ? { '.': data.exports } : data.exports;
      const entry = { dir, imports: entryMap(data.imports), exports: entryMap(exported), main: [data.source, data.module, data.main].filter(item => typeof item === 'string') };
      packages.set(dir, entry);
      if (typeof data.name === 'string' && data.name) named.set(data.name, entry);
    }
  }
  const above = (table, from) => { for (let dir = posix.dirname(from); ; dir = posix.dirname(dir)) { if (table.has(dir)) return table.get(dir); if (dir === '.') return null; } };

  // A project path without needing its ending: the server finds the file. Null for libraries.
  function locate(from, specifier) {
    const config = above(configs, from), targets = aliasTargets(specifier, config?.aliases ?? {}).filter(inside);
    const found = targets.find(exists);
    if (found) return found;
    if (specifier.startsWith('#')) {
      const own = above(packages, from), hit = own && aliasTargets(specifier, own.imports).map(target => join(own.dir, target)).find(exists);
      if (hit) return hit;
    }
    const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'), pack = named.get(name);
    if (pack) {
      const rest = specifier.slice(name.length + 1), listed = aliasTargets(rest ? './' + rest : '.', pack.exports);
      // Published entries often point at build output (dist/index.js), which is not read: try the same file in src.
      const candidates = [...listed, ...(rest ? [rest, 'src/' + rest] : [...pack.main, 'src/index', 'index', 'src/main'])].flatMap(item => [item, item.replace(/^(?:\.\/)?(?:dist|build|lib|out)\//, 'src/').replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')]);
      const hit = candidates.map(item => join(pack.dir, item)).find(exists);
      if (hit) return hit;
    }
    if (config?.baseUrl !== undefined && exists(join(config.baseUrl, specifier))) return join(config.baseUrl, specifier);
    if (specifier.startsWith('@/') && !config) {
      const dir = above(packages, from)?.dir ?? '.';
      const hit = [join(dir, 'src', specifier.slice(2)), join(dir, specifier.slice(2))].find(exists);
      if (hit) return hit;
    }
    // An alias whose file is not there yet still says where it will be. A catch-all '*' says nothing.
    return targets.length && !Object.hasOwn(config.aliases, '*') ? targets[0] : null;
  }
  const settings = { configs: [...configs].filter(([, item]) => Object.keys(item.aliases ?? {}).length || item.baseUrl !== undefined), named: [...named], imports: [...packages].filter(([, item]) => Object.keys(item.imports).length) };
  return {
    // Changes when a setting that moves imports changes, so files read under the old one are read again.
    signature: settings.configs.length || settings.named.length || settings.imports.length ? hash(settings) : '',
    resolve(from, specifier) {
      if (typeof specifier !== 'string' || !specifier || /^(?:\.|\/|[a-z]+:)/.test(specifier)) return null;
      const path = locate(from, specifier);
      if (!path || path === '.' || !inside(path)) return null;
      const relative = posix.relative(posix.dirname(from), path) || '.';
      return relative.startsWith('.') ? relative : './' + relative;
    },
  };
}
