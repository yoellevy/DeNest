// The local server: serves the canvas page and its documents to this computer only (127.0.0.1, with a random token),
// and opens blocks from the code without waking an agent.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPage } from './page.mjs';
import { openStore } from './store.mjs';
import { ping, readSession, sessionFile, version } from './client.mjs';
import { forgetCorrection, openInside } from '../map/project.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// One server per project. A lock left by a crash is taken over: its process is gone, or is another program by now.
async function takeLock(file, root) {
  for (let left = 5; left > 0; left--) {
    try { const fd = openSync(file, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd); return; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    let owner;
    try { owner = readFileSync(file, 'utf8'); } catch { continue; }
    // A server that is just starting gets a moment to answer.
    const pid = Number(owner), answers = async () => readSession(root)?.pid === pid && await ping(readSession(root));
    let running = false;
    for (let i = 0; i < 15 && !running && (!pid || alive(pid)); i++) { running = await answers(); if (!running) await new Promise(done => setTimeout(done, 100)); }
    if (running) break;
    try { if (readFileSync(file, 'utf8') === owner) unlinkSync(file); } catch { /* someone else took it over */ }
  }
  throw Object.assign(Error('DeNest is already running for this project'), { code: 'RUNNING' });
}

export async function startServer({ root, idleMinutes = 0 }) {
  root = resolve(root);
  const directory = join(root, '.denest'), lock = join(directory, 'server.lock');
  mkdirSync(directory, { recursive: true });
  await takeLock(lock, root);
  const release = () => { try { if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock); } catch { /* already gone */ } };
  let server, timer;
  try {
    const store = openStore(root), project = { root, store }, page = buildPage(), previous = readSession(root);
    // The same address and token after a restart, so an open page just carries on.
    const token = /^[0-9a-f]{64}$/.test(previous?.token) ? previous.token : randomBytes(32).toString('hex');
    let lastRequest = Date.now(), work = Promise.resolve();
    const started = new Set();

    // Requests the server answers itself, one after the other: open a block, forget a correction.
    const serve = () => {
      for (const [path, event] of Object.entries(store.read().docs)) {
        if (!/(^|\/)events\//.test(path) || event.handled || !['subgraph', 'forget'].includes(event.type) || started.has(path)) continue;
        started.add(path);
        const map = path.startsWith('pipelines/') ? path.split('/')[1] : 'main', id = path.split('/').at(-1);
        work = work.then(() => event.type === 'subgraph' ? openInside(project, map, event.nodeId, id) : forgetCorrection(project, map, event.fact, id)).catch(error => {
          const message = error.status ? error.message : 'DeNest could not do this: ' + error.message, meta = path.slice(0, path.indexOf('events/')) + 'meta/main';
          store.commit([{ op: 'update', path, data: { handled: true, error: message } }, { op: 'update', path: meta, data: { statusText: message.slice(0, 200) } }]);
        }).catch(error => console.error(error.message));
      }
    };

    server = createServer(async (req, res) => {
      const reply = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
      try {
        const host = `127.0.0.1:${server.address().port}`, path = req.url.split('?')[0];
        if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return reply(403, 'Invalid origin');
        if (path === '/' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'" });
          return res.end(page);
        }
        if (!['/api/state', '/api/ping', '/api/stop'].includes(path)) return reply(404, 'Not found');
        if (req.headers.authorization !== `Bearer ${token}`) return reply(401, 'Invalid session token');
        lastRequest = Date.now();
        if (path === '/api/ping') return reply(200, { version, pid: process.pid });
        if (path === '/api/stop' && req.method === 'POST') { reply(200, {}); server.close(); server.closeAllConnections(); return; }
        if (path === '/api/state' && req.method === 'GET') {
          const state = store.read(), since = new URLSearchParams(req.url.split('?')[1]).get('since');
          return reply(200, since === String(state.revision) ? { unchanged: true, revision: state.revision } : state);
        }
        if (path !== '/api/state' || req.method !== 'POST') return reply(405, 'Method not allowed');
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size <= 8_000_000) chunks.push(chunk); else if (size > 64_000_000) return req.destroy(); }
        if (size > 8_000_000) return reply(413, 'Payload too large');
        const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const state = store.commit(request.operations, request.revision);
        reply(200, state);
        serve();
      } catch (error) { reply(error.status ?? 400, error.errors ? { error: error.message, errors: error.errors } : error.message); }
    });
    const listen = port => new Promise((done, failed) => { server.once('error', failed); server.listen(port, '127.0.0.1', () => { server.off('error', failed); done(); }); });
    const before = Number(previous?.url && new URL(previous.url).port) || 0;
    await listen(before).catch(error => before && ['EADDRINUSE', 'EACCES'].includes(error.code) ? listen(0) : Promise.reject(error));
    const url = `http://127.0.0.1:${server.address().port}`;
    writeFileSync(sessionFile(root), JSON.stringify({ url, token, pid: process.pid, version }, null, 2), { mode: 0o600 });
    // An open page asks for news all the time; with none open for a while, the server ends itself.
    if (idleMinutes) timer = setInterval(() => { if (Date.now() - lastRequest > idleMinutes * 60000) { server.close(); server.closeAllConnections(); } }, 30000);
    server.on('close', () => { clearInterval(timer); release(); });
    serve();
    return { server, store, url, token, link: `${url}/#${token}`, idle: () => work };
  } catch (error) { server?.close(); release(); throw error; }
}
