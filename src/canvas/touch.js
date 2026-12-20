import { MIN_ZOOM, MAX_ZOOM } from './model.js';

// Keep the world point below the initial midpoint under the moving midpoint,
// including when zoom reaches its limits.
export function touchViewport(start, points, bounds) {
  const [a,b]=points;
  const x=(a.x+b.x)/2-bounds.left,y=(a.y+b.y)/2-bounds.top;
  const distance=Math.hypot(a.x-b.x,a.y-b.y);
  const zoom=Math.max(MIN_ZOOM,Math.min(MAX_ZOOM,start.zoom*distance/Math.max(1,start.distance)));
  return {zoom,panX:x-start.worldX*zoom,panY:y-start.worldY*zoom};
}

export function mountTouchGestures(svg, model, callbacks) {
  const fingers=new Map();
  let pending=null, timer=null, navigation=null, multi=false, dragging=false, held=false;
  let suppressCompatibilityClick=false;
  let lastTouchAt=-Infinity;
  // A menu may appear underneath the finger before release. Do not let the
  // browser's follow-up click activate an action the user has not tapped.
  document.addEventListener('pointerdown',e=>{suppressCompatibilityClick=false;lastTouchAt=e.pointerType==='touch'?performance.now():-Infinity;},true);
  document.addEventListener('click',e=>{
    if(suppressCompatibilityClick&&e.detail>0){e.preventDefault();e.stopImmediatePropagation();suppressCompatibilityClick=false;}
  },true);
  const stopTimer=()=>{clearTimeout(timer);timer=null;};
  const baseline=()=>{
    const [a,b]=[...fingers.values()],r=svg.getBoundingClientRect(),v=model.getState().view;
    navigation={zoom:v.zoom,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),worldX:((a.x+b.x)/2-r.left-v.panX)/v.zoom,worldY:((a.y+b.y)/2-r.top-v.panY)/v.zoom};
  };
  const clear=()=>{callbacks.deactivate?.();stopTimer();if(dragging)callbacks.cancel();dragging=false;pending=null;navigation=null;multi=false;held=false;fingers.clear();};
  const listen=(name,fn)=>svg.addEventListener(name,e=>{
    if(e.pointerType!=='touch')return;
    e.preventDefault();e.stopImmediatePropagation();fn(e);
  },{capture:true,passive:false});
  listen('pointerdown',e=>{
    callbacks.activate?.();
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    svg.setPointerCapture(e.pointerId);
    if(fingers.size>=2){
      stopTimer();if(dragging)callbacks.cancel();dragging=false;pending=null;held=false;multi=true;
      suppressCompatibilityClick=true;
      callbacks.navigate();baseline();return;
    }
    if(multi)return;
    pending={id:e.pointerId,x:e.clientX,y:e.clientY,target:e.target};held=false;
    timer=setTimeout(()=>{if(!pending||fingers.size!==1||dragging)return;held=true;suppressCompatibilityClick=true;callbacks.hold(pending);},520);
  });
  listen('pointermove',e=>{
    if(!fingers.has(e.pointerId))return;
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(multi){if(fingers.size>=2&&navigation)model.setViewport(touchViewport(navigation,[...fingers.values()],svg.getBoundingClientRect()));return;}
    if(!pending||held)return;
    const moved=Math.hypot(e.clientX-pending.x,e.clientY-pending.y)>8;
    if(moved){stopTimer();if(!dragging){dragging=!!callbacks.begin(pending);if(!dragging){pending=null;return;}}}
    if(dragging)callbacks.move(e);
  });
  listen('pointerup',e=>{
    if(!fingers.has(e.pointerId))return;
    suppressCompatibilityClick=true;
    stopTimer();fingers.delete(e.pointerId);
    if(multi){if(fingers.size>=2)baseline();if(!fingers.size)clear();return;}
    if(dragging)callbacks.end(e);
    else if(pending&&!held)callbacks.tap(pending,e);
    dragging=false;pending=null;held=false;callbacks.deactivate?.();
  });
  listen('pointercancel',()=>clear());
  svg.addEventListener('lostpointercapture',e=>{if(e.pointerType==='touch'&&fingers.has(e.pointerId))clear();});
  svg.addEventListener('contextmenu',e=>{
    if(pending||held||multi||performance.now()-lastTouchAt<1000){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  window.addEventListener('blur',clear);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
  return {cancel:clear};
}
