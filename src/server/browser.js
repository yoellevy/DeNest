// Gives the canvas page its documents from the local server: the small database surface src/canvas/sync.js uses.
(() => {
  const token = location.hash.slice(1);
  let state = { revision: -1, docs: {} };
  let transportDown = false;
  const listeners = new Set();
  async function api(method, body) {
    // A poll says which revision it has; when nothing changed the answer is a few bytes, not the whole project.
    const response = await fetch('/api/state' + (method === 'GET' && state.revision >= 0 ? '?since=' + state.revision : ''), { method, headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) {transportDown = true;throw Object.assign(new Error(await response.text()),{code:`HTTP_${response.status}`});}
    const next = await response.json();
    if (next.unchanged) {
      if (transportDown) { transportDown = false; for (const listener of listeners) listener.fn(listener.snapshot()); }
      return state;
    }
    if (next.revision > state.revision || (transportDown && next.revision === state.revision)) {
      state = next;
      transportDown = false;
      for (const listener of listeners) listener.fn(listener.snapshot());
    }
    return next;
  }
  const snap = path => ({ id: path.split('/').pop(), exists: Object.hasOwn(state.docs, path), data: () => structuredClone(state.docs[path]) });
  const subscribe = (snapshot, fn, fail) => {
    const listener = { snapshot, fn, fail };
    listeners.add(listener);
    queueMicrotask(() => fn(snapshot()));
    return () => listeners.delete(listener);
  };
  const doc = path => ({
    id: path.split('/').pop(), path,
    get: async () => { await api('GET'); return snap(path); },
    set: data => api('POST', { operations: [{ op: 'set', path, data }] }),
    update: data => api('POST', { operations: [{ op: 'update', path, data }] }),
    onSnapshot: (fn, fail) => subscribe(() => snap(path), fn, fail),
  });
  const collection = (name, order) => {
    const snapshot = () => {
      let docs = Object.keys(state.docs).filter(p => p.startsWith(name + '/') && p.split('/').length === name.split('/').length + 1).sort().map(snap);
      if (order) docs.sort((a, b) => (a.data()[order] ?? 0) - (b.data()[order] ?? 0));
      return { docs };
    };
    return { get: async () => { await api('GET'); return snapshot(); }, doc: id => doc(`${name}/${id ?? crypto.randomUUID()}`), orderBy: key => collection(name, key), onSnapshot: (fn, fail) => subscribe(snapshot, fn, fail) };
  };
  window.claude = { use: async name => {
    if (name === 'db') { await api('GET'); return { doc, collection }; }
    if (name === 'user') return { isOwner: async () => true };
    if (name === 'downloads') return { save: async ({ filename, data }) => {
      const url = typeof data === 'string' && data.startsWith('data:') ? data : URL.createObjectURL(data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : JSON.stringify(data)], { type: 'application/octet-stream' }));
      const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
      if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 1000);
    } };
    // The page cannot wake an agent: requests wait for the next message to it.
    return null;
  } };
  let polling = false, lastPoll = 0, failures = 0;
  setInterval(async () => {
    if (polling) return;
    if(globalThis.document && Date.now()-lastPoll < (failures?Math.min(30000,1000*2**failures):document.hidden?5000:0))return;
    polling = true;
    try { await api('GET');failures=0; } catch (error) {transportDown=true;failures++;for (const l of listeners) l.fail?.(Object.assign(new Error('Connection interrupted'),{code:error.code??'NETWORK'})); }
    finally { polling = false;lastPoll=Date.now(); }
  }, 750);
})();
