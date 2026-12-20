// The DeNest icon: a nest that opens into a map and closes again. The landing page uses the same one.
/* Each contour has the same Bézier topology in the nest and graph.
   Short details retract into the junctions. No path is swapped mid-flight. */
export function animateMark(svg){
 const tracks=[
 ['M266 350C119 225 268 159 375 146C404 143 409 187 380 191C175 218 204 317 531 406',
  'M183 410C340 410 317 173 493 173C493 173 493 173 493 173C493 173 493 173 493 173'],
 ['M266 350C310 385 271 429 305 458','M183 410C340 410 317 647 493 647'],
 ['M335 391C316 417 318 461 345 479','M493 173C493 315 493 502 493 647'],
 ['M335 391Q393 416 453 435','M493 173Q654 173 824 173'],
 ['M201 262C139 216 104 459 405 551','M183 410C340 410 317 647 493 647'],
 ['M209 284C171 397 310 495 520 531','M183 410C340 410 317 647 493 647'],
 ['M380 474C666 407 940 230 643 191C615 187 620 143 649 146C815 166 912 273 689 407C644 433 676 492 656 536Q650 550 632 557Q520 602 392 618',
  'M493 647C690 647 627 173 824 173C824 173 824 173 824 173C627 173 690 647 493 647C493 647 493 647 493 647Q493 647 493 647Q493 647 493 647'],
 ['M465 499Q560 470 634 435','M493 647Q493 412 493 173'],
 ['M310 575Q471 584 663 494','M493 647Q493 647 493 647'],
 ['M718 462Q838 373 817 279C812 253 852 245 859 272Q899 414 708 522',
  'M824 173Q824 274 824 317C824 370 824 435 824 491Q824 552 824 647'],
 ['M238 478C220 459 191 477 199 502C286 745 738 742 825 502C833 477 804 459 785 478C710 689 313 693 238 478',
  'M493 647C493 647 493 647 493 647C606 647 719 647 824 647C824 647 824 647 824 647C719 647 606 647 493 647'],
 ['M552 586Q639 601 693 591','M493 647Q654 647 824 647']
 ];
 const points=[[266,350,183,410],[335,391,493,173],[663,494,493,647],[718,462,824,173],[708,522,824,647]];
 const ns=svg.namespaceURI;
 const create=(tag,parent)=>parent.appendChild(document.createElementNS(ns,tag));
 // Peel the two upper loops back along their existing curves before
 // straightening the branches. Join the endpoints before moving the nodes.
 const middle=[
  'M244 389C154 258 254 175 434 186C434 186 434 186 434 186C434 186 434 186 434 186',
  'M244 389C267 457 296 592 534 621',
  'M434 186C384 369 358 530 534 621',
  'M434 186Q594 183 786 213',
  'M244 389C176 433 296 592 534 621',
  'M244 389C267 457 296 592 534 621',
  'M534 621C721 605 625 240 786 213C786 213 786 213 786 213C625 240 721 605 534 621C534 621 534 621 534 621Q534 621 534 621Q534 621 534 621',
  'M534 621Q434 527 434 186',
  'M534 621Q534 621 534 621',
  'M786 213Q819 266 828 323C841 398 823 479 809 523Q799 573 775 608',
  'M534 621C534 621 534 621 534 621C632 638 720 637 775 608C775 608 775 608 775 608C720 637 632 638 534 621',
  'M534 621Q685 639 775 608'
 ];
 const midPoints=[[244,389],[434,186],[534,621],[786,213],[775,608]];
 function tween(a,b,c,t){
  const k=t<.5?2*t:2*t-1,first=t<.5?a:b,end=t<.5?b:c;
  const tangent=(b-a)*(c-b)>0?2*(b-a)*(c-b)/(c-a):0;
  return first+(end-first)*k*k*(3-2*k)+tangent*(t<.5?k*k*(k-1):k*(k-1)*(k-1))
 }
 const group=create('g',svg),links=tracks.map(([nest,graph],j)=>{
   const path=create('path',group),nums=/\d+/g;
   const from=nest.match(nums).map(Number),to=graph.match(nums).map(Number),mid=middle[j].match(nums).map(Number);
   return t=>{let i=0;path.setAttribute('d',nest.replace(nums,()=>{const k=i++;return tween(from[k],mid[k],to[k],t).toFixed(2)}))}
 });
 const nodes=points.map(()=>create('circle',svg));
 function frame(t){
  group.setAttribute('stroke-width',17+10*t);
  links.forEach(update=>update(t));
  nodes.forEach((n,i)=>{
   const [x,y,u,v]=points[i];n.setAttribute('cx',tween(x,midPoints[i][0],u,t));n.setAttribute('cy',tween(y,midPoints[i][1],v,t));
   n.setAttribute('r',21+32*t);n.setAttribute('fill','currentColor');n.setAttribute('stroke','none')
  });
 }
 const motion=matchMedia('(prefers-reduced-motion: reduce)');
 const ease=t=>t*t*t*(10+t*(-15+6*t));
 let start=performance.now(),raf,visible=true,last=-1;
 function play(now){
  const time=(now-start)%11200;
  const t=time<3200?0:time<5200?ease((time-3200)/2000):time<7450?1:time<9450?1-ease((time-7450)/2000):0;
  if(t!==last){frame(t);last=t}
  if(visible&&!motion.matches)raf=requestAnimationFrame(play)
 }
 function reset(){
  cancelAnimationFrame(raf);start=performance.now();frame(0);last=0;
  if(visible&&!motion.matches)raf=requestAnimationFrame(play)
 }
 new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;reset()}).observe(svg);
 motion.addEventListener('change',reset);reset()
}
