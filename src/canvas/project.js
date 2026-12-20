import { emptyGraph } from './graph.js';
import { createSync, safeStorage } from './sync.js';

// One project store; independent pipeline documents, histories, chats and plans.
// main retains the v0.4 root paths so existing canvases upgrade without copying data.
export function createProjectSync({ claude, model, onChange = () => {}, storage = safeStorage() }) {
  let db, inner, unsubscribe, unsubscribeTree, busy = false;
  const project = { pipelines: [], activeId: null, busy: false, selection: [], groups: [], parents: {} };
  const fallback = { mode: 'loading', meta: null, versions: {}, chat: [], plans: {}, clashes: [] };
  const notify = () => onChange(api.state);
  const prefix = id => id === 'main' ? '' : `pipelines/${id}/`;
  const available = () => project.pipelines.filter(p => !p.deleted);
  const items = () => [...available(), ...project.groups];
  const descendants = ids => {
    const found = new Set(ids);
    let changed = true;
    while(changed) { changed=false; for(const item of items()) if(found.has(project.parents[item.id]) && !found.has(item.id)){found.add(item.id);changed=true;} }
    return found;
  };
  const roots = ids => [...new Set(ids)].filter(id => {
    if(!items().some(item=>item.id===id)) throw new Error('Selection no longer exists');
    const seen=new Set([id]); let parent=project.parents[id];
    while(parent && !seen.has(parent)){if(ids.includes(parent))return false;seen.add(parent);parent=project.parents[parent];}
    return true;
  });
  async function saveTree(groups, parents) {
    await db.doc('meta/project').set({groups,parents});
    project.groups=groups; project.parents=parents;
  }
  const scopedStorage = id => ({get:k=>storage.get(id === 'main' ? k : `${id}:${k}`),set:(k,v)=>storage.set(id === 'main' ? k : `${id}:${k}`,v),remove:k=>storage.remove(id === 'main' ? k : `${id}:${k}`)});
  async function activate(id) {
    inner?.stop();
    inner = null;
    project.activeId = id;
    storage.set('vpc-active-pipeline', id);
    model.load(emptyGraph('draft'));
    const base = prefix(id);
    inner = createSync({ model, pipelineId:id, storage:scopedStorage(id), onChange:notify, claude:{use:async name=>name === 'db' ? {doc:p=>db.doc(base+p),collection:p=>db.collection(base+p)} : claude.use(name)} });
    await inner.start();
    notify();
  }
  async function create(title = 'Untitled pipeline') {
    const projectMeta = await db.doc('meta/main').get();
    const id = `p${globalThis.crypto.randomUUID().replaceAll('-','')}`;
    const base = prefix(id);
    await db.doc(base+'graphs/v1').set(emptyGraph('v1'));
    await db.doc(base+'meta/main').set({title, target:projectMeta.data()?.target ?? project.target ?? '', currentVersion:'v1',status:'waiting_user',summary:'',progress:{},createdAt:Date.now()});
    await db.doc('pipelines/'+id).set({title,createdAt:Date.now(),deleted:false});
    return id;
  }
  async function mutate(fn) {
    if (busy || inner?.state.mode !== 'live') return false;
    busy = project.busy = true; notify();
    try { return await fn(); }
    catch(e) { inner.state.error = e.message; return false; }
    finally { busy = project.busy = false; notify(); }
  }
  const api = {
    get state() { return { ...(inner?.state ?? fallback), project }; },
    async start() {
      db = await claude?.use('db').catch(()=>null);
      if (!db) { inner = createSync({claude,model,onChange:notify,storage}); return inner.start(); }
      const user = await claude.use('user').catch(()=>null);
      const owner = user ? await user.isOwner().catch(()=>false) : true;
      const meta = await db.doc('meta/main').get();
      project.target = meta.data()?.target ?? '';
      const registry = await db.collection('pipelines').get();
      project.pipelines = registry.docs.map(d=>({id:d.id,...d.data()}));
      if (!project.pipelines.length && owner) {
        if (!meta.exists) {
          await db.doc('graphs/v1').set(emptyGraph('v1'));
          await db.doc('meta/main').set({title:'Pipeline 1',target:'',currentVersion:'v1',status:'waiting_user',summary:'',progress:{}});
        }
        await db.doc('pipelines/main').set({title:meta.data()?.title ?? 'Pipeline 1',createdAt:Date.now(),deleted:false});
        project.pipelines = [{id:'main',title:meta.data()?.title ?? 'Pipeline 1'}];
      }
      if (!project.pipelines.length && !owner && meta.exists) project.pipelines=[{id:'main',title:meta.data()?.title ?? 'Pipeline 1'}];
      if (!available().length && owner) { const id=await create('Pipeline 1'); project.pipelines.push({id,title:'Pipeline 1'}); }
      unsubscribe = db.collection('pipelines').onSnapshot(snap=>{
        project.pipelines=snap.docs.map(d=>({id:d.id,...d.data()}));
        project.selection=project.selection.filter(id=>items().some(item=>item.id===id)); notify();
      });
      unsubscribeTree=db.doc('meta/project').onSnapshot(doc=>{
        project.groups=doc.data()?.groups ?? []; project.parents=doc.data()?.parents ?? {};
        project.selection=project.selection.filter(id=>items().some(item=>item.id===id)); notify();
      });
      // A link from "denest map" names its map; otherwise the one opened last.
      const saved=new URLSearchParams(globalThis.location?.search ?? '').get('map') ?? storage.get('vpc-active-pipeline');
      await activate(available().find(p=>p.id===saved)?.id ?? available()[0]?.id ?? 'main');
    },
    selectProjectItems(ids) { if(busy)return; project.selection=[...new Set(ids)].filter(id=>items().some(item=>item.id===id)); notify(); },
    groupProjectItems(title='New group') { return mutate(async()=>{
      const selected=roots(project.selection); if(!selected.length)throw new Error('Select pipelines or groups first');
      const id='g'+globalThis.crypto.randomUUID().replaceAll('-','');
      const parents={...project.parents};
      const common=parents[selected[0]]; if(common && selected.every(key=>parents[key]===common))parents[id]=common;
      for(const key of selected)parents[key]=id;
      await saveTree([...project.groups,{id,title:String(title).trim().slice(0,100)||'New group'}],parents);
      project.selection=[id]; return id;
    }); },
    moveProjectItems(ids, target=null) { return mutate(async()=>{
      const selected=roots(ids); if(!selected.length)return;
      if(target && !project.groups.some(g=>g.id===target))throw new Error('Group not found');
      if(target && descendants(selected).has(target))throw new Error('Cannot move a group into itself or its descendants');
      const parents={...project.parents}; for(const id of selected){if(target)parents[id]=target;else delete parents[id];}
      await saveTree(project.groups,parents);
    }); },
    renameProjectGroup(id,title) { return mutate(async()=>{
      title=String(title).trim().slice(0,100);if(!title)throw new Error('Enter a group name');
      if(!project.groups.some(g=>g.id===id))throw new Error('Group not found');
      await saveTree(project.groups.map(g=>g.id===id?{...g,title}:g),project.parents);
    }); },
    ungroupProjectItems() { return mutate(async()=>{
      const removed=new Set(project.selection.filter(id=>project.groups.some(g=>g.id===id)));
      const parents={...project.parents};
      for(const id of Object.keys(parents)){
        let parent=parents[id];const seen=new Set();
        while(removed.has(parent)&&!seen.has(parent)){seen.add(parent);parent=project.parents[parent];}
        if(parent)parents[id]=parent;else delete parents[id];
      }
      for(const id of removed)delete parents[id];
      await saveTree(project.groups.filter(g=>!removed.has(g.id)),parents);project.selection=[];
    }); },
    deleteProjectItems() { return mutate(async()=>{
      const removed=descendants(roots(project.selection));if(!removed.size)return;
      const pipelines=available().filter(p=>removed.has(p.id));
      for(const p of pipelines){const meta=await db.doc(prefix(p.id)+'meta/main').get();if(['claude_working','executing'].includes(meta.data()?.status))throw new Error('Wait for selected pipelines to finish their work before deleting them.');}
      let next=project.activeId;
      if(removed.has(next))next=available().find(p=>!removed.has(p.id))?.id ?? await create('Pipeline 1');
      for(const p of pipelines)await db.doc('pipelines/'+p.id).update({deleted:true,deletedAt:Date.now()});
      const parents={...project.parents};for(const id of removed)delete parents[id];
      await saveTree(project.groups.filter(g=>!removed.has(g.id)),parents);
      project.selection=[];if(next!==project.activeId)await activate(next);
    }); },
    switchPipeline(id) { return mutate(async()=>{if (!available().some(p=>p.id===id)) throw new Error('Pipeline not found'); project.selection=[]; await activate(id);}); },
    createPipeline() { return mutate(async()=>activate(await create())); },
    renamePipeline(title) { return mutate(async()=>{
      title=String(title).trim().slice(0,100); if(!title) throw new Error('Enter a pipeline name');
      await db.doc(prefix(project.activeId)+'meta/main').update({title});
      await db.doc('pipelines/'+project.activeId).update({title});
    }); },
    deletePipeline() { return mutate(async()=>{
      if (['claude_working','executing'].includes(inner.state.meta?.status)) throw new Error('Wait for this pipeline’s work to finish before deleting it.');
      const id=project.activeId;
      const next=available().find(p=>p.id!==id)?.id ?? await create('Pipeline 1');
      await db.doc('pipelines/'+id).update({deleted:true,deletedAt:Date.now()});
      await activate(next);
    }); },
    stop() {inner?.stop();unsubscribe?.();unsubscribeTree?.();},
    canExport:()=>inner?.canExport() ?? false,
    nextVersionId:()=>inner.nextVersionId(),
    refreshPingMode:()=>inner.refreshPingMode(),
  };
  for (const name of ['send','requestPlan','requestSubgraph','approve','postChat','revert','exportFile','askAbout','forgetFact']) api[name]=(...args)=>{
    if(busy || !inner) return null;
    const result=inner[name](...args);
    if (!result?.then) return result;
    busy=project.busy=true; notify();
    return result.finally(()=>{busy=project.busy=false;notify();});
  };
  return api;
}
