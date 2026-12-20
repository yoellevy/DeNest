// "Nothing is sent anywhere beyond your coding agent" starts here: our code may only reach the local server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = fileURLToPath(new URL('..', import.meta.url));
const files = ['src', 'bin', 'hooks'].flatMap(folder => { try { return readdirSync(join(home, folder), { recursive: true }).map(file => join(folder, file)); } catch { return []; } }).filter(file => /\.(m?js|cjs|html)$/.test(file));

test('no code in src, bin or hooks contacts anything but 127.0.0.1', () => {
  const text = Object.fromEntries(files.map(file => [file.replaceAll('\\', '/'), readFileSync(join(home, file), 'utf8')]));
  assert.ok(files.length > 25);
  const using = pattern => Object.keys(text).filter(file => file !== 'src/read/acorn.cjs' && pattern.test(text[file].replace(/^\s*\/\/.*$/gm, ''))).sort();
  assert.deepEqual(using(/(?<![\w.])fetch\(/), ['src/server/browser.js', 'src/server/client.mjs']);
  assert.match(text['src/server/browser.js'], /fetch\('\/api\/state'/);
  assert.match(text['src/server/client.mjs'], /url\.hostname === '127\.0\.0\.1'/);
  assert.deepEqual(using(/['"](?:node:)?(?:https|http2|net|tls|dgram|dns)['"]|WebSocket|XMLHttpRequest|sendBeacon|EventSource|importScripts/), []);
  assert.deepEqual(using(/(?:from|import\(|require\()\s*['"](?:node:)?http['"]/), ['src/server/server.mjs']);
  assert.match(text['src/server/server.mjs'], /listen\(port, '127\.0\.0\.1'/);
  for (const [file, code] of Object.entries(text)) for (const [url] of code.matchAll(/https?:\/\/[\w.-]+/g)) assert.ok(/^http:\/\/(127\.0\.0\.1|www\.w3\.org)$/.test(url), `${file}: ${url}`);
});

test('connections while mapping: none outside this computer', async () => {
  const { Socket } = await import('node:net'), original = Socket.prototype.connect, seen = [];
  Socket.prototype.connect = function (...args) { seen.push(args[0]); return original.apply(this, args); };
  try { const { map } = await import('../src/map/index.mjs'), { mkdtempSync, cpSync, rmSync } = await import('node:fs'), { tmpdir } = await import('node:os');
    const root = mkdtempSync(join(tmpdir(), 'denest-local-')); cpSync(join(home, 'src', 'read'), join(root, 'read'), { recursive: true });
    try { assert.equal((await map(root, 'extractFacts')).mode, 'flow'); } finally { rmSync(root, { recursive: true, force: true }); }
  } finally { Socket.prototype.connect = original; }
  assert.deepEqual(seen, []);
});
