// The project's documents (.denest/store.json): maps with every version, and the requests sent from the canvas.
// One process writes it, the local server; commands go through that server.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateGraph } from '../canvas/graph.js';

const validPath = path => typeof path === 'string' && /^(pipelines\/[A-Za-z0-9_-]+|(?:pipelines\/[A-Za-z0-9_-]+\/)?(?:meta|graphs|chat|plans|events)\/[A-Za-z0-9_-]+)$/.test(path);
const isGraph = path => /(^|\/)graphs\//.test(path);
const refuse = (status, message, errors) => { throw Object.assign(Error(message), { status, errors }); };

export const storeFile = root => join(root, '.denest', 'store.json');
export function readStore(root) {
  const file = storeFile(root);
  if (!existsSync(file)) return { revision: 0, docs: {} };
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { throw Error('.denest/store.json could not be read. Restore it from a backup, or move it away to start with no maps'); }
}

// Whether a Send asks for code: blocks, arrows or kinds changed, or a note added or edited. The rest (names, looks,
// places, folding) only touches the map and is kept by itself.
const noteTexts = graph => new Set([...(graph?.notes ?? []).filter(note => note.id !== 'denest-gaps').map(note => [note.id, note.text]),
  ...[graph, ...Object.values(graph?.subgraphs ?? {})].flatMap(level => [...(level?.nodes ?? []), ...Object.values(level?.layers ?? {}).flatMap(layer => [...(layer?.nodes ?? []), ...(layer?.groups ?? [])])])
    .flatMap(item => (item.blockNotes ?? []).map(note => [note.id, note.text]))].map(item => JSON.stringify(item)));
export function newNotes(docs, base, event) {
  const graph = docs[base + 'graphs/' + event.version], before = noteTexts(docs[base + 'graphs/' + graph?.parent]);
  return new Set([...noteTexts(graph)].filter(item => !before.has(item)).map(item => JSON.parse(item)[0]));
}
function asksForCode(docs, base, event) {
  const { added, removed, changed, sketch } = event.brief ?? {};
  return [added, removed, changed, sketch?.added, sketch?.connected, sketch?.removed, sketch?.kinds].some(list => list?.length) || newNotes(docs, base, event).size > 0;
}
// A map waits for the agent exactly while it has an open Send.
function settle(docs) {
  const waiting = new Set();
  for (const [path, event] of Object.entries(docs)) {
    const at = path.indexOf('events/');
    if (at < 0 || (at && path[at - 1] !== '/') || event.handled) continue;
    const base = path.slice(0, at);
    if (event.type === 'revert') docs[path] = { ...event, handled: true };
    else if (event.type === 'send' && !asksForCode(docs, base, event)) docs[path] = { ...event, handled: true, response: 'Kept on the map' };
    else if (event.type === 'send') waiting.add(base);
  }
  for (const [path, meta] of Object.entries(docs)) {
    if (!path.endsWith('meta/main')) continue;
    const working = waiting.has(path.slice(0, -'meta/main'.length));
    if (working !== (meta.status === 'claude_working')) docs[path] = { ...meta, status: working ? 'claude_working' : 'waiting_user', statusText: working ? '' : meta.statusText ?? '' };
  }
}

export function applyOperations(state, { operations, revision }) {
  if (revision !== undefined && revision !== state.revision) refuse(409, 'Something else changed the maps; read them again and retry');
  if (!Array.isArray(operations) || !operations.length) refuse(400, 'Operations required');
  const docs = { ...state.docs };
  for (const { op, path, data } of operations) {
    if (!validPath(path) || !['set', 'create', 'update'].includes(op) || !data || typeof data !== 'object' || Array.isArray(data)) refuse(400, 'Invalid operation');
    if (op === 'create' && Object.hasOwn(docs, path)) refuse(409, 'Document exists');
    if (op === 'update' && !Object.hasOwn(docs, path)) refuse(404, 'Missing document');
    if (isGraph(path) && Object.hasOwn(docs, path)) refuse(409, 'Graph versions are immutable');
    const value = op === 'update' ? { ...docs[path], ...data } : data;
    if (isGraph(path)) {
      const result = validateGraph(value);
      if (!result.ok || value.id !== path.split('/').at(-1)) refuse(400, 'Invalid graph', result.errors);
    }
    docs[path] = value;
  }
  for (const [path, value] of Object.entries(docs)) if (path.endsWith('meta/main') && value.currentVersion && !docs[path.replace(/meta\/main$/, 'graphs/' + value.currentVersion)]) refuse(400, 'Current graph is missing');
  settle(docs);
  return { revision: state.revision + 1, docs };
}

export function openStore(root) {
  mkdirSync(join(root, '.denest'), { recursive: true });
  let state = readStore(root);
  const file = storeFile(root);
  return {
    read: () => state,
    commit(operations, revision) {
      const next = applyOperations(state, { operations, revision });
      writeFileSync(file + '.tmp', JSON.stringify(next));
      renameSync(file + '.tmp', file);
      return state = next;
    },
  };
}
