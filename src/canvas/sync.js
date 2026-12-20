import { clone, rebase, buildBrief } from './graph.js';
import { hasGraphChanges, normalizeGraph } from './model.js';

export const PING_ORDER = ['room', 'comment'];

export function versionNumber(id) {
  const m = /^v(\d+)$/.exec(id ?? '');
  return m ? Number(m[1]) : 0;
}

export function safeStorage() {
  let ls = null;
  try { ls = globalThis.localStorage ?? null; } catch { ls = null; }
  return {
    get(k) { try { return ls?.getItem(k) ?? null; } catch { return null; } },
    set(k, v) { try { ls?.setItem(k, v); } catch { /* storage full or blocked */ } },
    remove(k) { try { ls?.removeItem(k); } catch { /* blocked */ } },
  };
}

export function createSync({ claude, model, onChange = () => {}, now = () => Date.now(), storage = safeStorage(), pipelineId = 'main' }) {
  const s = { mode: 'loading', meta: null, versions: {}, chat: [], plans: {}, threads: [], proposal:null, loaded: null, clashes: [], pingMode: 'manual', error: null, connectionError:null };
  const draftKey = `vpc-draft:${globalThis.location?.pathname ?? ''}`;
  let db = null;
  let room = null;
  let comments = null;
  let downloads = null;
  let sending = false;
  let draftTimer = null, serverDraftTimer = null, serverDraft = null;
  const subscriptions = [];
  const set = (patch) => { Object.assign(s, patch); onChange(s); };
  const fail = (e) => set({ connectionError: e?.code==='HTTP_429'?'Live updates paused — retrying shortly':e?.code==='HTTP_401'?'Server access expired — reconnect to the server':'Connection interrupted — reconnecting…' });
  const writeError = (what) => (e) => set({ error: `${what} failed (${e?.code ?? e?.message ?? 'error'})` });

  const unsubscribeModel = model.subscribe((st) => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      if (st.dirty) storage.set(draftKey, JSON.stringify({ base: s.loaded, graph: st.graph }));
      else storage.remove(draftKey);
    }, 400);
    // The same draft kept on the server, so a message in the coding chat can send edits not sent yet.
    clearTimeout(serverDraftTimer);
    serverDraftTimer = setTimeout(() => {
      if (s.mode !== 'live' || !s.meta?.hosted || !db || !s.loaded) return;
      const now_ = model.getState();
      if (now_.dirty && hasGraphChanges(now_.graph, s.versions[s.loaded])) {
        if (serverDraft === now_.graph) return;
        serverDraft = now_.graph;
        db.doc('drafts/main').set({ ...clone(now_.graph), id: 'draft', draftBase: s.loaded }).catch(() => {});
      } else if (serverDraft) {
        serverDraft = null;
        db.doc('drafts/main').set({ cleared: true }).catch(() => {});
      }
    }, 2500);
  });

  function readDraft() {
    try { return JSON.parse(storage.get(draftKey) ?? 'null'); } catch { return null; }
  }

  function reconcile() {
    const cur = s.meta?.currentVersion;
    if (!cur || !s.versions[cur] || cur === s.loaded) return;
    const st = model.getState();
    if (st.dirty && s.loaded && s.versions[s.loaded]) {
      const { graph, clashes } = rebase(normalizeGraph(s.versions[s.loaded]), st.graph, normalizeGraph(s.versions[cur]));
      s.loaded = cur;
      // The edits were sent another way (from the coding chat): nothing is left to send.
      if (!clashes.length && !hasGraphChanges(graph, s.versions[cur])) { model.load(s.versions[cur]); storage.remove(draftKey); serverDraft = null; set({ clashes: [] }); return; }
      model.load(graph, { dirty: true });
      set({ clashes });
      return;
    }
    const draft = readDraft();
    s.loaded = cur;
    if (draft?.base === cur) {
      model.load(draft.graph, { dirty: true });
      set({ clashes: [] });
    } else if (draft?.base && s.versions[draft.base]) {
      // Claude moved on while the page was closed: keep the person's draft by rebasing it.
      const { graph, clashes } = rebase(normalizeGraph(s.versions[draft.base]), draft.graph, normalizeGraph(s.versions[cur]));
      model.load(graph, { dirty: true });
      set({ clashes });
    } else {
      model.load(s.versions[cur]);
      set({ clashes: [] });
    }
  }

  async function refreshPingMode() {
    for (const mode of PING_ORDER) {
      if (mode === 'room' && room) {
        const v = await room.canSendToClaudeSession().catch(() => 'off');
        if (v === 'available' || v === 'available_if_summoned') return set({ pingMode: 'room' });
      }
      if (mode === 'comment' && comments) {
        const v = await comments.canSendToClaude().catch(() => 'off');
        if (v === 'available') return set({ pingMode: 'comment' });
      }
    }
    return set({ pingMode: 'manual' });
  }

  // Must be called synchronously inside the click handler: the platform checks the gesture.
  function ping(data) {
    const payload = { label: `Pipeline ${data.event}${data.version ? ` ${data.version}` : ''}`, kind: 'pipeline-canvas', pipelineId, ...data };
    if (s.pingMode === 'room') {
      return room.sendToClaudeSession(payload, { deliver: 'send' }).catch(writeError('ping'));
    }
    if (s.pingMode === 'comment') {
      return (async () => {
        const anchor = await comments.anchorFor(globalThis.document?.getElementById('canvas'));
        await comments.sendToClaude({ anchor, text: `[pipeline-canvas] pipeline=${pipelineId} ${data.event}${data.version ? ` ${data.version}` : ''}` });
      })().catch(writeError('ping'));
    }
    return Promise.resolve();
  }

  const nextVersionId = () => `v${Math.max(0, versionNumber(s.meta?.currentVersion), ...Object.keys(s.versions).map(versionNumber)) + 1}`;
  const addEvent = (body) => db.collection('events').doc().set({ ...body, ...(pipelineId === 'main' ? {} : {pipelineId}), at: now(), handled: false });

  return {
    state: s,
    nextVersionId,
    refreshPingMode,
    canExport: () => !!downloads,
    stop() {
      clearTimeout(draftTimer);
      const st = model.getState();
      if (st.dirty) storage.set(draftKey, JSON.stringify({ base: s.loaded, graph: st.graph }));
      else storage.remove(draftKey);
      unsubscribeModel?.();
      for (const unsubscribe of subscriptions) unsubscribe?.();
    },
    async start() {
      const use = (name) => (claude ? claude.use(name).catch(() => null) : Promise.resolve(null));
      let user;
      [db, room, comments, downloads, user] = await Promise.all(['db', 'room', 'comments', 'downloads', 'user'].map(use));
      if (!db) {
        const draft = readDraft();
        if (draft) model.load(draft.graph, { dirty: true });
        return set({ mode: 'offline' });
      }
      // The store rule is write:"owner", so editors who are not the owner can only read.
      const canWrite = user ? await user.isOwner().catch(() => false) : true;
      await refreshPingMode();
      subscriptions.push(db.collection('graphs').onSnapshot((snap) => {
        const versions = {};
        for (const d of snap.docs) versions[d.id] = d.data();
        s.versions = versions;
        reconcile();
        set({connectionError:null});
      }, fail));
      subscriptions.push(db.doc('meta/main').onSnapshot((d) => {
        s.meta = d.exists ? d.data() : null;
        reconcile();
        set({connectionError:null});
      }, fail));
      subscriptions.push(db.collection('chat').orderBy('at').onSnapshot((snap) => set({ chat: snap.docs.map((d) => ({ id: d.id, ...d.data() })),connectionError:null }), fail));
      subscriptions.push(db.collection('plans').onSnapshot((snap) => {
        const plans = {};
        for (const d of snap.docs) plans[d.id] = d.data();
        set({ plans,connectionError:null });
      }, fail));
      subscriptions.push(db.doc('proposals/current').onSnapshot(doc=>set({proposal:doc.exists?doc.data():null}),fail));
      subscriptions.push(db.collection('threads').onSnapshot(snap => set({ threads: snap.docs.map(d => d.data()).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)) }), fail));
      return set({ mode: canWrite ? 'live' : 'readonly' });
    },
    send() {
      if (s.mode !== 'live' || sending || s.meta?.status === 'claude_working') return null;
      if(s.meta?.hosted&&!hasGraphChanges(model.getState().graph,s.versions[s.loaded]))return null;
      sending = true;
      const vId = nextVersionId();
      ping({ event: 'send', version: vId });
      return (async () => {
        try {
          const sent = model.getState().graph;
          const graph = { ...clone(sent), id: vId, parent: s.loaded, author: 'user', sentAt: now() };
          await db.doc(`graphs/${vId}`).set(graph);
          s.loaded = vId; // our own version: do not reload it
          const base = s.versions[graph.parent] ? normalizeGraph(s.versions[graph.parent]) : null;
          await addEvent({ type: 'send', version: vId, brief: buildBrief(base, graph) });
          await db.doc('meta/main').update({ currentVersion: vId, status: 'claude_working' });
          if (model.getState().graph === sent) {
            model.markClean();
            storage.remove(draftKey);
          }
          return vId;
        } catch (e) {
          writeError('send')(e);
          return null;
        } finally {
          sending = false;
          set({});
        }
      })();
    },
    requestPlan() {
      if (s.mode !== 'live' || s.meta?.status === 'claude_working' || !s.meta?.currentVersion) return null;
      const version = s.meta.currentVersion;
      if(!s.meta.hosted)ping({ event: 'plan', version });
      s.meta = { ...s.meta, status: 'claude_working' }; // lock at once; the snapshot confirms it
      return (async () => {
        await addEvent({ type: 'plan', version });
        if(!s.meta?.hosted)await db.doc('meta/main').update({ status: 'claude_working' });
      })().catch(writeError('plan request'));
    },
    // Apply a proposed map. Edits not sent yet that only touch the map (moves, looks, names) are saved first as a
    // version of their own, without asking the agent anything, and carried onto the new map by the server.
    applyProposal(proposal, allowRemoveSubgraphs) {
      if(s.mode!=='live'||s.meta?.status==='claude_working'||s.proposal?.jobId!==proposal.jobId)return null;
      return (async () => {
        let version = proposal.baseVersion;
        const st = model.getState();
        if (st.dirty && hasGraphChanges(st.graph, s.versions[s.loaded])) {
          version = nextVersionId();
          const graph = { ...clone(st.graph), id: version, parent: s.loaded, author: 'user', sentAt: now() };
          await db.doc(`graphs/${version}`).set(graph);
          s.loaded = version;
          await db.doc('meta/main').update({ currentVersion: version });
          if (model.getState().graph === st.graph) { model.markClean(); storage.remove(draftKey); }
        }
        await addEvent({type:'apply_proposal',version,jobId:proposal.jobId,allowRemoveSubgraphs});
      })().catch(writeError('apply proposal'));
    },
    approve() {
      if (s.mode !== 'live') return null;
      const version = s.meta?.currentVersion;
      ping({ event: 'approve', version });
      return (async () => {
        await addEvent({ type: 'approve', version });
        await db.doc('meta/main').update({ status: 'approved' });
      })().catch(writeError('approve'));
    },
    requestSubgraph(nodeId) {
      if (s.mode !== 'live' || s.meta?.status === 'claude_working') return null;
      return (async () => {
        if (model.getState().dirty && !await this.send()) return null;
        const version = s.loaded ?? s.meta?.currentVersion;
        await addEvent({ type: 'subgraph', nodeId, version });
        set({});
      })().catch(writeError('inner pipeline'));
    },
    // A question for the coding agent about the map itself: what runs in this block, or what is wrong with it. Edits
    // not sent yet stay unsent: this asks for no code change.
    askAbout(nodeId, text = '') {
      if (s.mode !== 'live' || s.meta?.status === 'claude_working') return null;
      const clean = String(text).trim().slice(0, 1000);
      return addEvent({ type: 'explain', nodeId, version: s.loaded ?? s.meta?.currentVersion, ...(clean ? { text: clean } : {}) }).then(() => set({})).catch(writeError('question'));
    },
    // Forget a fact DeNest was told; it draws the map again from the code.
    forgetFact(fact) {
      if (s.mode !== 'live') return null;
      return addEvent({ type: 'forget', fact, version: s.loaded ?? s.meta?.currentVersion }).then(() => set({})).catch(writeError('forget'));
    },
    // A reply on a review thread, and agreed, dropped or open.
    replyThread(id, { text = '', status } = {}) {
      const thread = s.threads.find(t => t.id === id), clean = String(text).trim().slice(0, 4000);
      if (!thread || s.mode !== 'live' || (!clean && !status)) return null;
      return db.doc('threads/' + id).update({ messages: [...(thread.messages ?? []), ...(clean ? [{ by: 'user', text: clean }] : [])], ...(status ? { status } : {}) }).catch(writeError('reply'));
    },
    // Whether the agent waits for the whole plan to be approved (default) or may start on agreed items.
    setStartBeforeApproval(on) {
      if (s.mode !== 'live') return null;
      return db.doc('meta/main').update({ startBeforeApproval: !!on }).catch(writeError('setting'));
    },
    postChat(text) {
      const clean = String(text ?? '').trim();
      if (!clean || s.mode !== 'live') return null;
      const ref = db.collection('chat').doc();
      ping({ event: 'chat', message: ref.id });
      return (async () => {
        await ref.set({ role: 'user', text: clean.slice(0, 4000), at: now() });
        await addEvent({ type: 'chat', message: ref.id });
      })().catch(writeError('chat'));
    },
    async revert(fromId) {
      if (s.mode !== 'live' || !s.versions[fromId] || s.meta?.status === 'claude_working') return null;
      const vId = nextVersionId();
      try {
        const graph = { ...clone(s.versions[fromId]), id: vId, parent: s.meta?.currentVersion ?? null, author: 'user', revertedFrom: fromId, sentAt: now() };
        await db.doc(`graphs/${vId}`).set(graph);
        await addEvent({ type: 'revert', version: vId, from: fromId });
        await db.doc('meta/main').update({ currentVersion: vId });
        return vId;
      } catch (e) {
        writeError('revert')(e);
        return null;
      }
    },
    exportFile(filename, data) {
      return downloads?.save({ filename, data }).catch(writeError('export'));
    },
  };
}
