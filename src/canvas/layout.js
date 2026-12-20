// Workspace layout is independent of pipeline graphs and their undo history.
export const WORKSPACE_VIEWS = ['projects','canvas','inspector'];
export function defaultLayout() {
  return {type:'split',axis:'x',ratio:.2,first:{type:'tabs',id:'left',tabs:['projects'],active:'projects'},second:{type:'split',axis:'x',ratio:.7,first:{type:'tabs',id:'center',tabs:['canvas'],active:'canvas'},second:{type:'tabs',id:'right',tabs:['inspector'],active:'inspector'}}};
}
export function validLayout(tree) {
  const views=[],ids=new Set();let count=0;
  const visit=n=>{
    if(!n||++count>40)return false;
    if(n.type==='split')return ['x','y'].includes(n.axis)&&Number.isFinite(n.ratio)&&n.ratio>=.1&&n.ratio<=.9&&visit(n.first)&&visit(n.second);
    if(n.type!=='tabs'||typeof n.id!=='string'||ids.has(n.id)||!Array.isArray(n.tabs)||!n.tabs.length||!n.tabs.includes(n.active))return false;
    ids.add(n.id);views.push(...n.tabs);return true;
  };
  return visit(tree)&&views.length===WORKSPACE_VIEWS.length&&new Set(views).size===views.length&&views.every(v=>WORKSPACE_VIEWS.includes(v));
}
export function moveLayout(tree, views, targetId, zone='center', before=null) {
  if(!validLayout(tree)||!['left','right','top','bottom','center'].includes(zone))throw new Error('Invalid layout move');
  const next=structuredClone(tree);let target;
  const visit=(n,fn)=>{fn(n);if(n.type==='split'){visit(n.first,fn);visit(n.second,fn);}};
  visit(next,n=>{if(n.type==='tabs'&&n.id===targetId)target=n;});
  if(!target||!views.length||new Set(views).size!==views.length||views.some(v=>!WORKSPACE_VIEWS.includes(v)))throw new Error('Invalid view or target');
  if(zone!=='center'&&target.tabs.every(v=>views.includes(v)))return next;
  visit(next,n=>{if(n.type==='tabs'){n.tabs=n.tabs.filter(v=>!views.includes(v));if(!n.tabs.includes(n.active))n.active=n.tabs[0];}});
  if(zone==='center'){
    const at=before&&target.tabs.includes(before)?target.tabs.indexOf(before):target.tabs.length;
    target.tabs.splice(at,0,...views);target.active=views[0];
  } else {
    const prior={...target,tabs:[...target.tabs]};
    const ids=new Set();visit(next,n=>{if(n.id)ids.add(n.id);});let id='dock1',i=1;while(ids.has(id))id='dock'+(++i);
    const fresh={type:'tabs',id,tabs:[...views],active:views[0]};
    for(const key of Object.keys(target))delete target[key];
    Object.assign(target,{type:'split',axis:['left','right'].includes(zone)?'x':'y',ratio:.5,first:['left','top'].includes(zone)?fresh:prior,second:['left','top'].includes(zone)?prior:fresh});
  }
  const prune=n=>{if(n.type==='tabs')return n.tabs.length?n:null;const a=prune(n.first),b=prune(n.second);return !a?b:!b?a:{...n,first:a,second:b};};
  const result=prune(next);if(!validLayout(result))throw new Error('Move would lose a view');return result;
}

export function mountWorkspace(root, getProjectKey) {
  const host=root.querySelector('.body');
  const views={projects:host.querySelector('.pipelines'),canvas:host.querySelector('.graph-space'),inspector:host.querySelector('.side')};
  const labels={projects:'Pipelines',canvas:'Canvas',inspector:'Chat / Details'};
  const parking=document.createElement('div');parking.hidden=true;root.append(parking);
  let tree=defaultLayout(),key=null,drag=null,resizing=null;
  const save=()=>{if(key)try{localStorage.setItem(key,JSON.stringify(tree));}catch{}};
  const element=(tag,className,text)=>{const e=document.createElement(tag);if(className)e.className=className;if(text)e.textContent=text;return e;};
  const clearPreview=()=>{for(const el of host.querySelectorAll('[data-drop-zone]'))delete el.dataset.dropZone;};
  const cancel=()=>{drag=null;clearPreview();};
  const minimum=(node,axis)=>node.type==='tabs'?(axis==='x'?160:120):node.axis===axis?minimum(node.first,axis)+minimum(node.second,axis)+6:Math.max(minimum(node.first,axis),minimum(node.second,axis));
  function paint(){
    const focus=document.activeElement;const selection=focus&&typeof focus.selectionStart==='number'?[focus.selectionStart,focus.selectionEnd]:null;
    for(const view of Object.values(views))parking.append(view);
    host.replaceChildren();host.classList.add('workspace');
    const draw=n=>{
      if(n.type==='split'){
        const split=element('div','dock-split dock-'+n.axis),a=draw(n.first),b=draw(n.second),handle=element('div','dock-resizer');
        const size=()=>{a.style.flex=`${n.ratio} 1 0`;b.style.flex=`${1-n.ratio} 1 0`;handle.setAttribute('aria-valuenow',String(Math.round(n.ratio*100)));};
        handle.tabIndex=0;handle.setAttribute('role','separator');handle.setAttribute('aria-label',n.axis==='x'?'Resize panel widths':'Resize panel heights');handle.setAttribute('aria-orientation',n.axis==='x'?'vertical':'horizontal');handle.setAttribute('aria-valuemin','10');handle.setAttribute('aria-valuemax','90');
        const clamp=ratio=>{const span=(n.axis==='x'?split.clientWidth:split.clientHeight)-6;const lo=Math.max(.1,minimum(n.first,n.axis)/span),hi=Math.min(.9,1-minimum(n.second,n.axis)/span);return lo<=hi?Math.max(lo,Math.min(hi,ratio)):Math.max(.1,Math.min(.9,ratio));};
        handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();handle.setPointerCapture(e.pointerId);resizing={start:n.ratio};};
        handle.onpointermove=e=>{if(!resizing||!handle.hasPointerCapture(e.pointerId))return;const box=split.getBoundingClientRect();n.ratio=clamp(n.axis==='x'?(e.clientX-box.left)/box.width:(e.clientY-box.top)/box.height);size();};
        handle.onpointerup=e=>{if(!handle.hasPointerCapture(e.pointerId))return;handle.releasePointerCapture(e.pointerId);resizing=null;save();};
        handle.onpointercancel=()=>{if(resizing){n.ratio=resizing.start;size();resizing=null;}};
        handle.onkeydown=e=>{if(e.key==='Escape'&&resizing){n.ratio=resizing.start;resizing=null;size();return;}if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(e.key))return;e.preventDefault();n.ratio=clamp(e.key==='Home'?.5:n.ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-.03:.03));size();save();};
        split.append(a,handle,b);size();return split;
      }
      const pane=element('section','dock-pane');pane.dataset.dockId=n.id;const bar=element('div','dock-tabs'),body=element('div','dock-content');bar.setAttribute('role','tablist');
      const begin=(e,ids)=>{drag=[...ids];e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','workspace:'+ids.join(','));};
      const grip=element('span','dock-grip','⠿');grip.title='Drag the whole panel';grip.draggable=true;grip.ondragstart=e=>begin(e,n.tabs);bar.append(grip);
      for(const id of n.tabs){
        const button=element('button','dock-tab',labels[id]);button.dataset.workspaceView=id;button.draggable=true;button.setAttribute('role','tab');button.setAttribute('aria-selected',String(n.active===id));
        button.onclick=()=>{n.active=id;paint();save();};button.ondragstart=e=>{e.stopPropagation();begin(e,[id]);};bar.append(button);
        views[id].hidden=n.active!==id;body.append(views[id]);
      }
      const menu=element('select','dock-move');menu.setAttribute('aria-label','Move active workspace tab');
      menu.append(new Option('Move tab…',''));
      const destinations=[];const collect=x=>{if(x.type==='tabs')destinations.push(x);else{collect(x.first);collect(x.second);}};collect(tree);
      for(const destination of destinations)for(const zone of ['center','left','right','top','bottom'])menu.append(new Option(`${zone==='center'?'Join':zone} ${destination.tabs.map(id=>labels[id]).join(' / ')}`,destination.id+'|'+zone));
      menu.onchange=()=>{if(!menu.value)return;const [target,zone]=menu.value.split('|');tree=moveLayout(tree,[n.active],target,zone);paint();save();};bar.append(menu);
      const zoneAt=e=>{if(bar.contains(e.target))return 'center';const box=pane.getBoundingClientRect(),x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height;return x<.23?'left':x>.77?'right':y<.25?'top':y>.75?'bottom':'center';};
      pane.ondragover=e=>{if(!drag)return;e.preventDefault();e.stopPropagation();clearPreview();pane.dataset.dropZone=zoneAt(e);};
      pane.ondrop=e=>{if(!drag)return;e.preventDefault();e.stopPropagation();const zone=zoneAt(e),before=e.target.closest('[data-workspace-view]')?.dataset.workspaceView;tree=moveLayout(tree,drag,n.id,zone,before);cancel();paint();save();};
      pane.append(bar,body);return pane;
    };
    const frame=draw(tree);frame.classList.add('dock-root');frame.style.minWidth=minimum(tree,'x')+'px';frame.style.minHeight=minimum(tree,'y')+'px';host.append(frame);
    if(focus?.isConnected){focus.focus({preventScroll:true});if(selection)focus.setSelectionRange(...selection);}
  }
  const reset=element('button','reset-layout','Reset layout');reset.title='Restore the default panel layout';reset.onclick=()=>{tree=defaultLayout();paint();save();};root.querySelector('.topbar').append(reset);
  host.addEventListener('dragend',cancel);document.addEventListener('keydown',e=>{if(e.key==='Escape')cancel();});
  paint();
  return {refresh(){const target=getProjectKey();if(!target||key===`vpc-layout:${target}`)return;key=`vpc-layout:${target}`;try{const saved=JSON.parse(localStorage.getItem(key));tree=validLayout(saved)?saved:defaultLayout();}catch{tree=defaultLayout();}paint();}};
}
