// Puts the canvas into one page: the modules in src/canvas share one scope, so imports and exports are dropped.
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const strip = text => text.split('\n').filter(line => !/^import\s[^;]*from\s+['"][^'"]+['"];?\s*$/.test(line)).join('\n').replace(/^export\s+(?=(async\s+)?(function|const|let|class)\b)/gm, '');
const modules = ['mark', 'graph', 'model', 'sync', 'project', 'workspace', 'touch', 'search', 'view', 'main'];

// adapter: the script that gives the page its documents; the local server's by default.
export function buildPage({ adapter = read('server/browser.js'), head = '' } = {}) {
  const js = modules.map(name => strip(read(`canvas/${name}.js`))).join('\n');
  if ((js + adapter).includes('</script')) throw Error('Unsafe script terminator');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1">' + head + '</head><body>' +
    `<script>${adapter}</script>` + read('canvas/canvas.html').replace('/*__CSS__*/', () => read('canvas/canvas.css')).replace('/*__JS__*/', () => `(() => {\n${js}\n})();`) + '</body></html>';
}

// One map as a file that opens anywhere, to look at and not to send: its current version only, and no connection at all.
export function exportPage(title, graph) {
  graph = structuredClone(graph);
  for (const level of [graph, ...Object.values(graph.subgraphs ?? {})]) for (const item of [...(level.layers?.logic?.nodes ?? []), ...(level.layers?.logic?.groups ?? [])]) delete item.quote;
  const docs = { 'pipelines/map': { title }, 'pipelines/map/meta/main': { title, currentVersion: 'v1', status: 'waiting_user', statusText: 'A shared map' }, 'pipelines/map/graphs/v1': { ...graph, id: 'v1', parent: null } };
  const data = JSON.stringify(docs).replace(/[<\u2028\u2029]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const head = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">`;
  return buildPage({ head, adapter: `(() => {
  const docs = ${data};
  const snap = path => ({ id: path.split('/').pop(), exists: Object.hasOwn(docs, path), data: () => docs[path] && structuredClone(docs[path]) });
  const list = name => ({ docs: Object.keys(docs).filter(path => path.startsWith(name + '/') && !path.slice(name.length + 1).includes('/')).map(snap) });
  const doc = path => ({ get: async () => snap(path), onSnapshot: fn => { queueMicrotask(() => fn(snap(path))); return () => {}; } });
  const collection = name => ({ doc: id => doc(name + '/' + id), get: async () => list(name), orderBy: () => collection(name), onSnapshot: fn => { queueMicrotask(() => fn(list(name))); return () => {}; } });
  window.claude = { use: async name => name === 'db' ? { doc, collection } : name === 'user' ? { isOwner: async () => false } : null };
})();` });
}
