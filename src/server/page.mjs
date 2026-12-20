// Puts the canvas into one page: the modules in src/canvas share one scope, so imports and exports are dropped.
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const strip = text => text.split('\n').filter(line => !/^import\s[^;]*from\s+['"][^'"]+['"];?\s*$/.test(line)).join('\n').replace(/^export\s+(?=(async\s+)?(function|const|let|class)\b)/gm, '');
const modules = ['graph', 'model', 'sync', 'project', 'workspace', 'touch', 'search', 'view', 'main'];

// adapter: the script that gives the page its documents; the local server's by default.
export function buildPage({ adapter = read('server/browser.js') } = {}) {
  const js = modules.map(name => strip(read(`canvas/${name}.js`))).join('\n');
  if ((js + adapter).includes('</script')) throw Error('Unsafe script terminator');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' +
    `<script>${adapter}</script>` + read('canvas/canvas.html').replace('/*__CSS__*/', () => read('canvas/canvas.css')).replace('/*__JS__*/', () => `(() => {\n${js}\n})();`) + '</body></html>';
}
