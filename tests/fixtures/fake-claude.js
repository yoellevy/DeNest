// In-memory stand-in for the artifact runtime (window.claude) for Node and Playwright tests.
export function createFakeClaude({ db = true, room = 'available', comments = 'off', owner = true, editor = false, seed = {} } = {}) {
  const docs = new Map(Object.entries(seed).map(([p, d]) => [p, structuredClone(d)]));
  const listeners = new Set();
  const log = { pings: [], comments: [], downloads: [], writes: [] };
  let counter = 0;

  const snap = (path) => {
    const body = docs.get(path);
    return {
      id: path.split('/').pop(),
      exists: body !== undefined,
      data: () => (body === undefined ? undefined : structuredClone(body)),
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  };
  const inCollection = (col, path) => path.startsWith(`${col}/`) && !path.slice(col.length + 1).includes('/');
  const cmp = (a, op, b) => ({ '==': a === b, '!=': a !== b, '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b })[op] ?? false;
  const runQuery = (q) => {
    let list = [...docs.keys()].filter((p) => inCollection(q.col, p)).sort().map(snap);
    for (const [f, op, v] of q.where) list = list.filter((d) => cmp(d.data()[f], op, v));
    if (q.order) {
      const [f, dir] = q.order;
      list.sort((a, b) => ((a.data()[f] ?? Infinity) > (b.data()[f] ?? Infinity) ? 1 : -1) * (dir === 'desc' ? -1 : 1));
    }
    if (q.lim) list = list.slice(0, q.lim);
    return {
      docs: list, size: list.length, empty: list.length === 0,
      docChanges: () => list.map((doc, i) => ({ type: 'added', doc, oldIndex: -1, newIndex: i })),
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  };
  const notify = (path) => queueMicrotask(() => {
    for (const l of listeners) {
      if (l.doc === path) l.fn(snap(path));
      else if (l.query && inCollection(l.query.col, path)) l.fn(runQuery(l.query));
    }
  });
  const write = (path, body) => {
    docs.set(path, structuredClone(body));
    log.writes.push(path);
    notify(path);
  };

  const docRef = (path) => ({
    id: path.split('/').pop(),
    path,
    get: async () => snap(path),
    set: async (body) => write(path, body),
    update: async (patch) => {
      if (!docs.has(path)) throw { code: 'invalid_argument', message: `no document ${path}` };
      write(path, { ...docs.get(path), ...patch });
    },
    delete: async () => { docs.delete(path); notify(path); },
    onSnapshot(fn) {
      const l = { doc: path, fn };
      listeners.add(l);
      queueMicrotask(() => fn(snap(path)));
      return () => listeners.delete(l);
    },
    collection: (sub) => colRef(`${path}/${sub}`),
  });
  const query = (q) => ({
    where: (f, op, v) => query({ ...q, where: [...q.where, [f, op, v]] }),
    orderBy: (f, dir = 'asc') => query({ ...q, order: [f, dir] }),
    limit: (n) => query({ ...q, lim: n }),
    get: async () => runQuery(q),
    onSnapshot(fn) {
      const l = { query: q, fn };
      listeners.add(l);
      queueMicrotask(() => fn(runQuery(q)));
      return () => listeners.delete(l);
    },
  });
  const colRef = (col) => ({
    ...query({ col, where: [], order: null, lim: 0 }),
    path: col,
    doc: (id) => docRef(`${col}/${id ?? `auto${String(++counter).padStart(4, '0')}`}`),
    add: async (body) => {
      const r = docRef(`${col}/auto${String(++counter).padStart(4, '0')}`);
      await r.set(body);
      return r;
    },
  });

  const namespaces = {
    db: db ? { doc: docRef, collection: colRef } : null,
    room: room === 'off' ? null : {
      canSendToClaudeSession: async () => room,
      sendToClaudeSession: async (data, opts) => { log.pings.push({ data, opts }); return { to: 'pane' }; },
    },
    comments: comments === 'off' ? null : {
      canSendToClaude: async () => comments,
      anchorFor: async () => ({ kind: 'element' }),
      sendToClaude: async (target) => { log.comments.push(target); return { threadId: `t${log.comments.length}`, commentId: 'c1' }; },
    },
    user: { isOwner: async () => owner, canEdit: async () => owner || editor },
    downloads: { save: async (req) => { log.downloads.push(req); return { saved: true }; } },
  };
  return {
    claude: { use: async (name) => namespaces[name] ?? null },
    docs,
    log,
    write,
    read: (path) => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  };
}
