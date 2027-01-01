/* Placement manager. Geometry is image-owned; agents supply only a placement enum. */
import {el} from './components.js';
import {createDisplayQueue} from './display-state.js';
import {createDisplayCard} from './display-card.js';
import {CATALOG} from './face-catalog.js';
const STAGE={x:60,y:200,w:960,h:1660}; // Stage lane, canvas px: not owner-movable
// The smallest canvas height a foreground card needs to stay readable (title, source, two body lines and
// footer) per text scale, measured with maximum admitted titles in tests/face-slots-browser.py (292/327/386/446
// at 0.85/1/1.25/1.5), rounded up. All sit under the 480 agent-main catalog minimum, which therefore governs.
export const CARD_MIN={0.85:300,1:340,1.25:400,1.5:460};
export function createDisplaySurface({host,clock=()=>performance.now(),capabilities={},emit=()=>({ok:false}),onDismiss=()=>{},lanes=null,onGeometry=()=>{},onCard=()=>{}}){
  const queue=createDisplayQueue({clock}),windows=new Map(),lane=el('div',{class:'display-placement-lane'}),toasts=el('div',{class:'display-toast-lane'});
  let scale=1,allowed=true,disposed=false,selected=null,context={},reported='null';
  // The foreground card this render actually placed, from the control feed (it has a revision and the
  // frame generation), or null. Reported only on change; the ACK reporter confirms it is painted
  // before control hears it (an app may play sound only while its card is on glass).
  // A picture-only row reserves the foreground but has no text window. Never confirm it as a plain card.
  let picture=null;
  function report(row,pictureOnly=false){
    const generation=queue.generation();
    const card=row&&row.revision>=1&&generation?{publisher:row.publisher,id:row.message.id,revision:row.revision,generation:String(generation)}:null;
    if(card&&pictureOnly)card.pictureOnly=true;
    const key=JSON.stringify(card);if(key===reported)return;reported=key;onCard(card);
  }
  const capsKey=()=>['imageAssets','galleryAssets','localVideo','localAudio'].map(k=>capabilities[k]===true?1:0).join('');
  // Toast keys already laid out once. Only arrivals may retire toasts for lane capacity: when the lane shrinks
  // under existing toasts (a face page change, a text-scale step) the overflow is hidden, still queued with its TTL
  // running, and comes back when capacity returns or a visible toast expires (face-pages spec 8.2).
  let seenToasts=new Set();
  host.classList.add('display-surface');host.replaceChildren(lane,toasts);host.hidden=true;
  function geometry(){
    const width=globalThis.innerWidth||1080,height=globalThis.innerHeight||1920;
    const physical=width>=900&&height>=1400,margin=physical?60:24;
    if(!lanes)return {width,height,margin,laneWidth:width-2*margin,top:physical?440:Math.floor(height*.23),budget:physical?1000:Math.floor(height*.52)};
    // Face slot rects (canvas px) through the .screen scale and its horizontal letterbox (idle.css --u).
    const u=Math.min(width,height*.5625)/1080,ox=(width-1080*u)/2,px=r=>({x:ox+r.x*u,y:r.y*u,w:r.w*u,h:r.h*u});
    const main=px(lanes.main);
    return {width,height,u,ox,margin:main.x,laneWidth:main.w,top:main.y,budget:main.h,main,toast:px(lanes.toast),stage:px(STAGE),max:lanes.max};
  }
  // Main beside a toast rect it intersects (spec 15, D4: toasts may layer). Main moves to the larger side above
  // (toast top - 24) or below (toast bottom + 24) only when that side still holds the slot's configured minimum
  // (catalog agent-main minH) and the card's readable minimum at this scale. Otherwise Main never shrinks: it keeps
  // its whole rect and the slots stack by their owner z (laneOrder).
  function mainLane(base,toast,u){
    if(!(toast.x<base.x+base.w&&base.x<toast.x+toast.w&&toast.y<base.y+base.h&&base.y<toast.y+toast.h))return base;
    const above=toast.y-24*u-base.y,below=base.y+base.h-(toast.y+toast.h+24*u);
    const need=Math.max(CATALOG.apps['agent-main'].minH[String(scale)]??480,CARD_MIN[scale]??480)*u;
    if(Math.max(above,below)<need)return base;
    return above>=below?{...base,h:above}:{...base,y:toast.y+toast.h+24*u,h:below};
  }
  // Paint order of the two slot lanes inside the surface's own stacking context (z-index 100, under the Header
  // and Stage bar at 101): ascending owner z, ties to face array order. Without a face, toasts stay above.
  function laneOrder(){
    if(!lanes?.main||!lanes?.toast)return {main:'',toast:''};
    const mz=lanes.main.z??0,tz=lanes.toast.z??0,mi=lanes.main.index??0,ti=lanes.toast.index??1;
    const mainAbove=mz>tz||mz===tz&&mi>ti;return {main:mainAbove?'2':'1',toast:mainAbove?'1':'2'};
  }
  // Window height for text from an estimate of its wrapped lines (Manrope ≈ 0.58 em per character).
  function textHeight(m,g){
    const font=m.size==='read'?36:48,perLine=Math.max(8,Math.floor(g.laneWidth/(font*scale*0.58)));
    const lines=m.content.body.split(/\r?\n/).reduce((n,part)=>n+Math.max(1,Math.ceil(part.length/perLine)),0);
    return 200+lines*font*1.32;
  }
  function drop(row){queue.dismiss(row.publisher,row.message.id);onDismiss(row.publisher,row.message.id);}
  function measure(row,g){
    const m=row.message,p=m.placement;
    // A list window starts tall enough for its rows (glance 5 / read 7 per page, brief §6b);
    // fitHeight() then shrinks every window to its rendered content.
    if(p!=='toast'&&m.type==='list'){const read=m.size==='read',rows=Math.min(m.content.items.length,read?7:5);
      return Math.min(g.budget,Math.ceil((160+rows*(read?160:185))*scale));}
    if(p!=='toast'&&m.type==='notify')return Math.min(g.budget,Math.ceil((40+4*48*1.25)*scale));
    const base=p==='toast'?(['text','notify'].includes(m.type)?(m.size==='glance'?360:300):600):m.type==='text'?textHeight(m,g):m.type==='table'?800:['image','gallery'].includes(m.type)?600:420;
    return Math.min(g.budget,Math.ceil(base*scale));
  }
  function reconcile(nodes){const old=Array.from(lane.children);if(old.length!==nodes.length||old.some((x,i)=>x!==nodes[i]))lane.replaceChildren(...nodes);}
  function render(){
    if(disposed)return;
    const snapshot=queue.snapshot();
    const run=picture&&snapshot.find(row=>row.message.placement==='stage'&&row.publisher===picture.publisher&&
      row.message.id===picture.id&&row.revision===picture.revision);
    const visibleRows=()=>queue.snapshot().filter(row=>!run||row.key!==run.key);
    let rows=run?visibleRows():snapshot;const foreground=rows.find(r=>r.message.placement!=='toast');
    const mode=run||foreground?.message.placement==='stage'?'stage':'ambient';
    host.setAttribute('data-mode',mode);host.setAttribute('data-layout','regions-v2');host.setAttribute('data-text-scale',String(scale));
    host.ownerDocument?.documentElement?.setAttribute('data-display-mode',allowed&&(run||rows.length)?mode:'ambient');
    host.ownerDocument?.documentElement?.setAttribute('data-display-foreground',String(allowed&&!!(run||foreground)));
    if(!rows.length||!allowed){
      host.hidden=true;onGeometry({mode:'ambient',foreground:false,toasts:0,main:null});report(allowed?run:null,!!run);
      if(!rows.length){for(const v of windows.values())v.view.dispose();windows.clear();lane.replaceChildren();toasts.replaceChildren();}
      return;
    }
    const g=geometry(),notices=rows.filter(r=>r.message.placement==='toast');
    let arrivals=notices.filter(r=>!seenToasts.has(r.key)).length;const hidden=new Set();
    const shed=()=>{const oldest=notices.slice().sort((a,b)=>a.order-b.order)[0];notices.splice(notices.indexOf(oldest),1);
      if(arrivals>0){arrivals--;drop(oldest);}else hidden.add(oldest.key);};
    const baseTop=mode==='stage'?(g.height>=1400?200:Math.floor(g.height*.16)):g.top;
    const bottom=mode==='stage'?g.height-g.margin:g.top+g.budget;
    const zoom=g.toast?g.u:g.laneWidth/960,toastTop=g.toast?g.toast.y:g.top+20*zoom;let noticeHeight=notices.length?(g.width>=900&&g.height>=1400?240:Math.min(g.budget*(foreground?0.4:1),Math.max(240*zoom,260*scale))):0;
    // The brief reserves a fixed top-right lane. At larger text sizes fewer
    // notices fit: retire oldest, never shrink type or overflow the lane.
    if(g.toast)noticeHeight=notices.length?g.toast.h:0;
    while(g.toast&&notices.length>g.max)shed();
    const minimumToast=8+36*scale*1.4;
    while(notices.length>1&&notices.length*minimumToast+(notices.length-1)*8>noticeHeight){
      shed();
    }
    rows=visibleRows().filter(r=>!hidden.has(r.key));
    seenToasts=new Set(queue.snapshot().filter(r=>r.message.placement==='toast').map(r=>r.key));
    let top=notices.length?toastTop+noticeHeight+24*zoom:baseTop,foregroundHeight=bottom-top;
    let laneLeft=g.margin,laneWidth=g.laneWidth;
    if(g.toast){const base=mode==='stage'?g.stage:g.main,shown=notices.length?mainLane(base,g.toast,g.u):base;top=shown.y;foregroundHeight=shown.h;laneLeft=shown.x;laneWidth=shown.w;}
    const toastLeft=g.toast?g.toast.x:g.margin+410*zoom,toastWidth=g.toast?g.toast.w:550*zoom;
    onGeometry({mode,foreground:!!foreground,toasts:notices.length,main:g.u?{x:(laneLeft-g.ox)/g.u,y:top/g.u,w:laneWidth/g.u,h:foregroundHeight/g.u}:null});
    for(const [key,v]of windows)if(!rows.some(r=>r.key===key)){v.view.dispose();windows.delete(key);}
    host.style.setProperty('--lane-left',laneLeft+'px');host.style.setProperty('--lane-width',laneWidth+'px');
    host.style.setProperty('--lane-top',top+'px');host.style.setProperty('--lane-height',foregroundHeight+'px');
    host.style.setProperty('--toast-top',toastTop+'px');host.style.setProperty('--toast-height',noticeHeight+'px');
    host.style.setProperty('--toast-left',toastLeft+'px');host.style.setProperty('--toast-width',toastWidth+'px');
    const order=laneOrder();lane.style.zIndex=order.main;toasts.style.zIndex=order.toast;
    const foregroundNodes=[],toastNodes=[];
    for(const row of rows){
      const placement=row.message.placement,isToast=placement==='toast';
      const width=isToast?toastWidth:laneWidth;
      const height=isToast?Math.floor((noticeHeight-Math.max(0,notices.length-1)*8)/notices.length):foregroundHeight;
      const fingerprint=JSON.stringify(row.message)+'|'+width+'|'+height+'|'+scale+'|'+capsKey();
      let window=windows.get(row.key);
      if(window&&window.fingerprint!==fingerprint){window.view.dispose();windows.delete(row.key);window=null;}
      if(!window){
        const node=el('section',{class:'display-window','data-window-placement':placement,tabindex:'0'});
        node.addEventListener('pointerdown',()=>{selected=row.key;});node.addEventListener('focusin',()=>{selected=row.key;});
        node.style.setProperty('--window-height',height+'px');node.style.setProperty('--window-width',width+'px');
        node.style.setProperty('--toast-lines',String(Math.max(1,Math.min(4,Math.floor((height-8)/(36*scale*1.4))))));
        const view=createDisplayCard({host:node,clock,capabilities,emit,bounds:{width,height},onLayout:()=>render(),
          remainingFor:(publisher,id)=>queue.snapshot().find(r=>r.publisher===publisher&&r.message.id===id)?.remaining_ms,
          onDismiss:(publisher,id)=>{queue.dismiss(publisher,id);onDismiss(publisher,id);render();}});
        view.setTextScale(scale);view.setContext(context);view.show(row.publisher,row.message);
        window={node,view,fingerprint,maximum:height};windows.set(row.key,window);
      }else window.view.tick();
      if(!isToast&&mode==='ambient')window.node.style.setProperty('--window-height',window.view.fitHeight(window.maximum)+'px');
      (isToast?toastNodes:foregroundNodes).push(window.node);
    }
    reconcile(foregroundNodes);
    const old=Array.from(toasts.children);if(old.length!==toastNodes.length||old.some((x,i)=>x!==toastNodes[i]))toasts.replaceChildren(...toastNodes);
    selected=windows.has(selected)?selected:foreground?.key||notices.at(-1)?.key;
    host.setAttribute('data-size',foreground?.message.size||'read');host.hidden=false;
    const placed=foreground&&windows.get(foreground.key)?.node;
    report(run||(placed&&foregroundNodes.includes(placed)?foreground:null),!!run);
  }
  return {
    queue,
    show(publisher,message){const id=queue.show(publisher,message);selected=id;render();return id;},
    apply(frame,settings={}){
      queue.apply(frame);
      picture=settings.stage?.without_card===true?settings.stage:null;
      if([.85,1,1.25,1.5].includes(settings.textScale))scale=settings.textScale;render();},tick:render,
    /* Live capability changes (media-v1 display.assets): cards rebuild so an image never shows without them. */
    setCapabilities(value){const next={...capabilities,...value};if(JSON.stringify(next)===JSON.stringify(capabilities))return;capabilities=next;render();},
    setLanes(value){lanes=value&&{main:{...value.main},toast:{...value.toast},max:value.max};render();},
    setTextScale(value){if(![.85,1,1.25,1.5].includes(value))throw new TypeError('Unsupported text scale');scale=value;for(const v of windows.values())v.view.setTextScale(scale);render();},
    setContext(value){context=value;for(const v of windows.values())v.view.setContext(value);},
    setVisible(value){allowed=value===true;for(const v of windows.values())v.view.setVisible(allowed);render();},
    next(delta=1){
      const current=windows.get(selected),state=current?.view.pageState();
      if(!current||!allowed)return false;
      if(state.page+(delta<0?-1:1)>=0&&state.page+(delta<0?-1:1)<state.total){const moved=current.view.next(delta);render();return moved;}
      const ids=[...windows.keys()],index=ids.indexOf(selected);selected=ids[(index+(delta<0?-1:1)+ids.length)%ids.length];
      if(ids.length===1){current.view.next(delta);render();}return true;
    },
    clear(publisher,id){queue.clear(publisher,id);render();},
    close(){for(const row of queue.snapshot())drop(row);render();},
    dispose(){report(null);host.ownerDocument?.documentElement?.setAttribute('data-display-mode','ambient');host.ownerDocument?.documentElement?.setAttribute('data-display-foreground','false');disposed=true;for(const v of windows.values())v.view.dispose();windows.clear();queue.clearAll();host.replaceChildren();host.hidden=true;},
  };
}
