/* Placement manager. Geometry is image-owned; agents supply only a placement enum. */
import {el} from './components.js';
import {createDisplayQueue} from './display-state.js';
import {createDisplayCard} from './display-card.js';
export function createDisplaySurface({host,clock=()=>performance.now(),capabilities={},emit=()=>({ok:false}),onDismiss=()=>{}}){
  const queue=createDisplayQueue({clock}),windows=new Map(),lane=el('div',{class:'display-placement-lane'}),toasts=el('div',{class:'display-toast-lane'});
  let scale=1,allowed=true,disposed=false,selected=null,context={};
  host.classList.add('display-surface');host.replaceChildren(lane,toasts);host.hidden=true;
  function geometry(){
    const width=globalThis.innerWidth||1080,height=globalThis.innerHeight||1920;
    const physical=width>=900&&height>=1400,margin=physical?60:24;
    return {width,height,margin,laneWidth:width-2*margin,top:physical?440:Math.floor(height*.23),budget:physical?1000:Math.floor(height*.52)};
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
    let rows=queue.snapshot();const foreground=rows.find(r=>r.message.placement!=='toast');
    const mode=foreground?.message.placement==='stage'?'stage':'ambient';
    host.setAttribute('data-mode',mode);host.setAttribute('data-layout','regions-v2');host.setAttribute('data-text-scale',String(scale));
    host.ownerDocument?.documentElement?.setAttribute('data-display-mode',allowed&&rows.length?mode:'ambient');
    host.ownerDocument?.documentElement?.setAttribute('data-display-foreground',String(allowed&&!!foreground));
    if(!rows.length||!allowed){
      host.hidden=true;
      if(!rows.length){for(const v of windows.values())v.view.dispose();windows.clear();lane.replaceChildren();toasts.replaceChildren();}
      return;
    }
    const g=geometry(),notices=rows.filter(r=>r.message.placement==='toast');
    const baseTop=mode==='stage'?(g.height>=1400?200:Math.floor(g.height*.16)):g.top;
    const bottom=mode==='stage'?g.height-g.margin:g.top+g.budget;
    const zoom=g.laneWidth/960,toastTop=g.top+20*zoom,noticeHeight=notices.length?(g.width>=900&&g.height>=1400?240:Math.min(g.budget*(foreground?0.4:1),Math.max(240*zoom,260*scale))):0;
    // The brief reserves a fixed top-right lane. At larger text sizes fewer
    // notices fit: retire oldest, never shrink type or overflow the lane.
    const minimumToast=8+36*scale*1.4;
    while(notices.length>1&&notices.length*minimumToast+(notices.length-1)*8>noticeHeight){
      const oldest=notices.slice().sort((a,b)=>a.order-b.order)[0];notices.splice(notices.indexOf(oldest),1);drop(oldest);
    }
    rows=queue.snapshot();
    const top=notices.length?toastTop+noticeHeight+24*zoom:baseTop,foregroundHeight=bottom-top;
    for(const [key,v]of windows)if(!rows.some(r=>r.key===key)){v.view.dispose();windows.delete(key);}
    host.style.setProperty('--lane-left',g.margin+'px');host.style.setProperty('--lane-width',g.laneWidth+'px');
    host.style.setProperty('--lane-top',top+'px');host.style.setProperty('--lane-height',foregroundHeight+'px');
    host.style.setProperty('--toast-top',toastTop+'px');host.style.setProperty('--toast-height',noticeHeight+'px');
    host.style.setProperty('--toast-left',(g.margin+410*zoom)+'px');host.style.setProperty('--toast-width',(550*zoom)+'px');
    const foregroundNodes=[],toastNodes=[];
    for(const row of rows){
      const placement=row.message.placement,isToast=placement==='toast';
      const width=isToast?550*zoom:g.laneWidth;
      const height=isToast?Math.floor((noticeHeight-Math.max(0,notices.length-1)*8)/notices.length):foregroundHeight;
      const fingerprint=JSON.stringify(row.message)+'|'+width+'|'+height+'|'+scale;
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
  }
  return {
    queue,
    show(publisher,message){const id=queue.show(publisher,message);selected=id;render();return id;},
    apply(frame,settings={}){queue.apply(frame);if([.85,1,1.25,1.5].includes(settings.textScale))scale=settings.textScale;render();},tick:render,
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
    dispose(){host.ownerDocument?.documentElement?.setAttribute('data-display-mode','ambient');host.ownerDocument?.documentElement?.setAttribute('data-display-foreground','false');disposed=true;for(const v of windows.values())v.view.dispose();windows.clear();queue.clearAll();host.replaceChildren();host.hidden=true;},
  };
}
