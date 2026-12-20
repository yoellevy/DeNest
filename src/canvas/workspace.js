// Canvas chrome only: graph data and agent transitions stay in their existing modules.
export function mountCanvasWorkspace(root, model, sync, refreshPanel, renderIcon) {
  const $ = s => root.querySelector(s);
  root.classList.add('canvas-workspace');
  const body=$('.body'), header=$('.topbar'), side=$('.side'), projects=$('.pipelines');
  const make=(tag,cls,text)=>{const e=document.createElement(tag);e.className=cls;if(text)e.textContent=text;return e;};
  const button=(label,fn,iconName)=>{const e=make('button','workspace-action');e.type='button';if(iconName)e.insertAdjacentHTML('afterbegin',renderIcon(iconName));e.append(make('span','action-label',label));e.onclick=fn;return e;};
  let open=null, dismissed=null, contextPoint=null, menuView='main';
  const history=make('section','workspace-popup history-popup');history.hidden=true;history.setAttribute('aria-label','History');
  history.append(make('h3','','History'),$('.toolbar-group[aria-label="History"]'));
  const menu=make('section','workspace-popup board-menu');menu.hidden=true;menu.setAttribute('aria-label','Board menu');
  const menuMain=make('div','menu-main'),exportMenu=make('div','menu-export');menu.append(menuMain,exportMenu);
  const settings=make('section','workspace-popup settings-popup');settings.hidden=true;settings.setAttribute('aria-label','Settings');
  const touchMenu=make('section','workspace-popup touch-context');touchMenu.hidden=true;touchMenu.setAttribute('aria-label','Context actions');body.append(touchMenu);
  const themeLabel=make('label','','Appearance');const theme=document.createElement('select');theme.id='theme-setting';theme.setAttribute('aria-label','Appearance');
  for(const [value,label] of [['system','System'],['light','Light'],['dark','Dark']])theme.add(new Option(label,value));
  let preference='system';try{preference=localStorage.getItem('denest-theme')||'system';}catch{}
  if(!['system','light','dark'].includes(preference))preference='system';
  const applyTheme=()=>{document.documentElement.dataset.theme=preference;document.documentElement.style.colorScheme=preference==='system'?'light dark':preference;};
  theme.value=preference;applyTheme();theme.onchange=()=>{preference=theme.value;applyTheme();try{localStorage.setItem('denest-theme',preference);}catch{}};
  themeLabel.append(theme);settings.append(make('h3','','Settings'),themeLabel,make('p','setting-help','System follows your device appearance.'));
  settings.append(make('h3','','Touch controls'),make('p','setting-help','Two fingers to pan and zoom. One finger to tap or drag objects. Hold for more actions.'));
  const close=()=>{open=null;refresh();};
  function show(name){if(name==='menu')menuView='main';open=open===name?null:name;if(open==='plan'||open==='manage'){
    model.select([]);sync.selectProjectItems?.([]);$(`[data-tab="${open}"]`).click();
  }refresh();}
  const picker=button('Pipelines ▾',()=>show('projects'));picker.id='project-picker';picker.setAttribute('aria-expanded','false');
  const menuButton=button('',()=>show('menu'),'more');menuButton.id='board-menu-toggle';menuButton.setAttribute('aria-label','Board menu');
  const title=$('#title');title.title='Double-click to rename pipeline';
  header.insertBefore(picker,header.querySelector('.spacer'));header.insertBefore(title,picker);header.insertBefore($('#pipeline-name'),picker);
  header.append(menuButton);
  menuMain.append(make('h3','menu-heading','Pipeline'));
  for(const [text,name,glyph] of [['History','history','history'],['Plan','plan','plan'],['Manage pipeline','manage','settings']])menuMain.append(button(text,()=>show(name),glyph));
  menuMain.append($('#tidy'));
  const exportButton=button('Export',()=>{menuView='export';refresh();},'download');exportButton.id='open-export';exportButton.insertAdjacentHTML('beforeend',renderIcon('right'));menuMain.append(exportButton);
  menuMain.append(make('div','menu-separator'),button('Settings',()=>show('settings'),'settings'));
  exportMenu.append(button('Back',()=>{menuView='main';refresh();},'left'),make('h3','menu-heading','Export'),$('.toolbar-group[aria-label="Export"]'));
  const tools=$('.tools');tools.append($('#undo'),$('#redo'));
  tools.insertBefore($('#group'),$('#add-note'));tools.insertBefore($('#ungroup'),$('#add-note'));
  for(const [id,label] of [['add-block','Block'],['group','Group'],['add-note','Note']]){
    const text=make('span','tool-label',label);$('#'+id).append(text);
  }
  for(const id of ['undo','redo'])$('#'+id).querySelector('span')?.remove();
  const dock=make('div','canvas-dock');body.append(dock);dock.append(tools,$('#send'));
  const zoom=make('nav','canvas-zoom');zoom.setAttribute('aria-label','Canvas view');zoom.append($('#zoom-out'),$('#zoom-label'),$('#zoom-in'),$('#fit'));body.append(zoom);
  const hint=make('span','canvas-hint','Drag empty canvas to pan · Shift-drag to select');body.append(hint);
  const compareBadge=button('Exit comparison',()=>{const c=$('#compare');c.checked=false;c.dispatchEvent(new Event('change'));});compareBadge.classList.add('comparison-badge');body.append(compareBadge);
  for(const [el,name] of [[projects,'projects'],[side,'inspector'],[history,'history'],[menu,'menu'],[settings,'settings']]){
    el.classList.add('workspace-popup');el.dataset.popup=name;
    const x=button('×',()=>{if(name==='inspector'){dismissed=selectionKey();}close();});x.classList.add('popup-close');x.setAttribute('aria-label','Close panel');el.prepend(x);
    if(el!==projects&&el!==side)body.append(el);
  }
  // The block panel can be minimized to a small button. It starts minimized on small windows, and on larger ones
  // whenever it would cover the selected block; the person's own minimize or restore then holds for the session.
  let minimized=false, choice=null;
  const minimize=button('',()=>{minimized=true;choice='min';refresh();},'minus');minimize.classList.add('popup-minimize');minimize.setAttribute('aria-label','Minimize panel');minimize.title='Minimize panel';
  side.prepend(minimize);
  const restore=button('Details',()=>{minimized=false;choice='open';refresh();},'settings');restore.classList.add('inspector-restore');restore.setAttribute('aria-label','Show block panel');restore.hidden=true;
  side.parentElement.append(restore);
  const small=()=>innerWidth<900||innerHeight<620;
  function covers(){
    const id=model.getState().selection[0],block=id&&root.querySelector(`#viewport [data-id="${CSS.escape(id)}"]`),stage=$('.stage');
    if(!block||!stage)return false;
    const b=block.getBoundingClientRect(),s=stage.getBoundingClientRect(),width=Math.min(380,s.width-32),height=Math.min(side.offsetHeight||440,s.height-116);
    const panel={left:s.right-16-width,right:s.right-16,top:s.top+16,bottom:s.top+16+height};
    return b.right>panel.left&&b.left<panel.right&&b.bottom>panel.top&&b.top<panel.bottom;
  }
  const decide=()=>{minimized=choice==='min'||(choice!=='open'&&(small()||covers()));};
  $('#toggle-pipelines').hidden=true;
  // Keep legacy chat and global-note data available to the existing sync renderer,
  // but remove those views from the interface.
  for(const tab of ['chat','notes'])$(`[data-tab="${tab}"]`).hidden=true;
  const selectionKey=()=>`${sync.state.project?.activeId||''}:${model.getState().view.level}:${model.getState().selection.join(',')}`;
  let lastSelection='';
  function refresh(){
    const state=model.getState(),key=selectionKey();
    const gridSize=24*state.view.zoom*(state.view.zoom<.5?2:1);
    $('.stage').style.backgroundSize=`${gridSize}px ${gridSize}px`;
    $('.stage').style.backgroundPosition=`${state.view.panX}px ${state.view.panY}px`;
    if(key!==lastSelection){dismissed=null;lastSelection=key;if(state.selection.length){open=null;decide();}}
    projects.hidden=open!=='projects';history.hidden=open!=='history';menu.hidden=open!=='menu';settings.hidden=open!=='settings';
    touchMenu.hidden=open!=='touch';
    menuMain.hidden=menuView!=='main';exportMenu.hidden=menuView!=='export';
    if(open==='touch'&&contextPoint){
      touchMenu.style.left=`${Math.max(12,Math.min(innerWidth-touchMenu.offsetWidth-12,contextPoint.x))}px`;
      touchMenu.style.top=`${Math.max(72,Math.min(innerHeight-touchMenu.offsetHeight-140,contextPoint.y+12))}px`;
    }
    picker.setAttribute('aria-expanded',String(open==='projects'));menuButton.setAttribute('aria-expanded',String(open==='menu'));
    const projectSelection=!!sync.state.project?.selection?.length;
    const selected=state.selection.length>0;
    const workflow=open==='plan'||open==='manage';
    const inspector=selected&&dismissed!==key&&!open&&!workflow&&!(projectSelection&&open==='projects');
    side.hidden=!(workflow||(projectSelection&&open==='projects')||(inspector&&!minimized));
    restore.hidden=!(inspector&&minimized);
    minimize.hidden=!inspector;
    side.classList.toggle('workflow-panel',workflow||projectSelection);
    if(workflow){$('#pipeline-area').hidden=false;$('#selection-area').hidden=true;}
    compareBadge.hidden=!$('#compare').checked;
    const currentLevel=state.view.level==='root'?state.graph:state.graph.subgraphs[state.view.level];
    $('#ungroup').hidden=!state.selection.some(id=>currentLevel?.groups.some(g=>g.id===id));

  }
  document.addEventListener('pointerdown',e=>{
    if(e.target.closest('.workspace-popup,#project-picker,#board-menu-toggle'))return;
    if(open)close();
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    if(!$('#editor').hidden)return;
    if(open){close();menuButton.focus();}else if(!side.hidden){dismissed=selectionKey();refresh();$('#canvas').focus();}
  });
  window.addEventListener('resize',refresh);
  new ResizeObserver(refresh).observe(side);
  refreshPanel();refresh();
  return {
    refresh,
    closeTransientPanels(){open=null;refresh();},
    openPlan(){if(open!=='plan')show('plan');},
    dismissSelection(){dismissed=selectionKey();open=null;refresh();},
    revealSelection(force=false){dismissed=null;open=null;if(force){minimized=false;choice='open';}refresh();},
    showContext(point,title,actions){
      contextPoint=point;
      open='touch';dismissed=selectionKey();touchMenu.replaceChildren(make('h3','',title));
      const x=button('×',close);x.classList.add('popup-close');x.setAttribute('aria-label','Close actions');touchMenu.append(x);
      const actionIcons={'Details':'settings','Block notes':'note','Inner pipeline':'group','Select multiple':'group','Duplicate':'duplicate','Group selection':'group','Delete selection':'trash','Add block':'block','Add note':'note','Clear selection':'ungroup','Fit pipeline':'fit'};
      for(const [label,fn] of actions)touchMenu.append(button(label,()=>{close();fn();},actionIcons[label]));
      touchMenu.scrollTop=0;refresh();
    }
  };
}
