// How commands reach the project's local server: find it, start it when it is not there, read and commit.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = fileURLToPath(new URL('../../', import.meta.url));
export const version = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).version;
export const sessionFile = root => join(root, '.denest', 'session.json');
export const markerFile = root => join(root, '.denest', 'local.json');

export function readSession(root) {
  try {
    const session = JSON.parse(readFileSync(sessionFile(root), 'utf8')), url = new URL(session.url);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password ? session : null;
  } catch { return null; }
}
// The folder that holds this project's maps: the nearest one above that has them, else none.
export function findRoot(from) {
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    if (existsSync(markerFile(folder))) return folder;
    if (folder === parse(folder).root) return null;
  }
}

const call = (session, path, init = {}, timeout = 30000) => fetch(new URL(path, session.url), { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout),
  headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' } });
export async function ping(session) {
  try { const response = await call(session, '/api/ping', {}, 1500); return response.ok ? await response.json() : null; } catch { return null; }
}

export async function stopServer(root) {
  const session = readSession(root);
  if (!session || !await ping(session)) return false;
  await call(session, '/api/stop', { method: 'POST' }).catch(() => {});
  for (let i = 0; i < 30 && existsSync(join(root, '.denest', 'server.lock')); i++) await new Promise(done => setTimeout(done, 100));
  return true;
}

// Starts or reuses the server, and returns a store with read() and commit().
export async function connect(root) {
  root = resolve(root);
  mkdirSync(join(root, '.denest'), { recursive: true });
  if (!existsSync(markerFile(root))) writeFileSync(markerFile(root), JSON.stringify({ format: 1 }) + '\n');
  // The session's token and rebuildable files stay out of git; the maps are the developer's to share or ignore.
  const ignore = join(root, '.denest', '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, 'session.json\nserver.lock\nserver.log\ncache/\n*.tmp\n');
  let session = readSession(root), running = session && await ping(session);
  if (running && running.version !== version) { await stopServer(root); running = null; }
  if (!running) {
    const log = openSync(join(root, '.denest', 'server.log'), 'w');
    const child = spawn(process.execPath, [join(home, 'bin', 'denest.mjs'), 'serve', '--root', root], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log] });
    closeSync(log); child.unref();
    for (let i = 0; i < 100 && !running; i++) { await new Promise(done => setTimeout(done, 100)); session = readSession(root); running = session && await ping(session); }
    if (!running) throw Error('The local DeNest server did not start. See .denest/server.log');
  }
  const request = async (method, body) => {
    const response = await call(session, '/api/state', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json();
    if (!response.ok) throw Object.assign(Error(typeof value === 'string' ? value : [value.error, ...(value.errors ?? []).slice(0, 2)].join(': ')), { status: response.status });
    return value;
  };
  return { read: () => request('GET'), commit: (operations, revision) => request('POST', { operations, revision }),
    link: map => `${session.url}/${map ? `?map=${encodeURIComponent(map)}` : ''}#${session.token}` };
}
