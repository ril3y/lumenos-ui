/* Placement manager. Geometry is image-owned; agents supply only a placement enum. */
import {el} from './components.js';
import {createDisplayQueue} from './display-state.js';
import {createDisplayCard} from './display-card.js';
export function createDisplaySurface({host,clock=()=>performance.now(),capabilities={},emit=()=>({ok:false}),onDismiss=()=>{}}){
  const queue=createDisplayQueue({clock}),windows=new Map(),lane=el('div',{class:'display-placement-lane'});
  let scale=1,allowed=true,disposed=false,selected=null,context={};
  host.classList.add('display-surface');host.replaceChildren(lane);host.hidden=true;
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
    let rows=queue.snapshot();if(!rows.length||!allowed){host.hidden=true;if(!rows.length){for(const v of windows.values())v.view.dispose();windows.clear();reconcile([]);}return;}
    const g=geometry(),chronological=rows.slice().sort((a,b)=>a.order-b.order);
    const stage=chronological.filter(r=>r.message.placement==='stage'),half=chronological.filter(r=>r.message.placement==='half');
    let chosen,mode;
    if(stage.length){mode='stage';chosen=stage.slice(-1);for(const row of stage.slice(0,-1))drop(row);}
    else if(half.length){mode='half';chosen=half.slice(-1);for(const row of half.slice(0,-1))drop(row);}
    else{
      mode='ambient';chosen=chronological;
    }
    host.setAttribute('data-mode',mode);host.setAttribute('data-text-scale',String(scale));
    const visible=new Set(chosen.map(r=>r.key));
    for(const [key,v]of windows)if(!visible.has(key)){v.view.dispose();windows.delete(key);}
    host.style.setProperty('--lane-left',g.margin+'px');host.style.setProperty('--lane-width',g.laneWidth+'px');
    host.style.setProperty('--lane-top',(mode==='half'?Math.floor(g.height/2):g.top)+'px');
    host.style.setProperty('--lane-height',(mode==='half'?g.height-Math.floor(g.height/2)-g.margin:g.budget)+'px');
    const elements=[];
    for(const row of chosen){
      const placement=row.message.placement;
      const width=mode==='stage'?g.width:placement==='toast'?Math.min(550,g.laneWidth):g.laneWidth;
      const height=mode==='stage'?g.height:mode==='half'?g.height-Math.floor(g.height/2)-g.margin:measure(row,g);
      const fingerprint=JSON.stringify(row.message)+'|'+width+'|'+height+'|'+scale;
      let window=windows.get(row.key);
      if(window&&window.fingerprint!==fingerprint){window.view.dispose();windows.delete(row.key);window=null;}
      if(!window){
        const node=el('section',{class:'display-window','data-window-placement':placement,tabindex:'0'});
        node.addEventListener('pointerdown',()=>{selected=row.key;});node.addEventListener('focusin',()=>{selected=row.key;});
        node.style.setProperty('--window-height',height+'px');node.style.setProperty('--window-width',width+'px');
        const view=createDisplayCard({host:node,clock,capabilities,emit,bounds:{width,height},onLayout:()=>render(),
          remainingFor:(publisher,id)=>queue.snapshot().find(x=>x.publisher===publisher&&x.message.id===id)?.remaining_ms??null,onDismiss:(publisher,id)=>{
          queue.dismiss(publisher,id);onDismiss(publisher,id);render();
        }});
        view.setTextScale(scale);view.setContext(context);view.show(row.publisher,row.message);
        window={node,view,fingerprint,maximum:height};windows.set(row.key,window);
      }else window.view.tick();
      elements.push(window.node);
    }
    reconcile(elements);host.hidden=false;
    if(mode==='ambient'){
      while(chosen.filter(row=>row.message.placement==='toast').length>3){const index=chosen.findIndex(row=>row.message.placement==='toast'),row=chosen.splice(index,1)[0];drop(row);windows.get(row.key).view.dispose();windows.delete(row.key);}
      let total=0;
      for(const row of chosen){const item=windows.get(row.key);item.height=item.view.fitHeight(item.maximum);item.node.style.setProperty('--window-height',item.height+'px');total+=item.height;}
      total+=Math.max(0,chosen.length-1)*16;
      while(chosen.length>1&&total>g.budget){const row=chosen.shift(),item=windows.get(row.key);drop(row);total-=item.height+16;item.view.dispose();windows.delete(row.key);}
      reconcile(chosen.map(row=>windows.get(row.key).node));
    }
    selected=windows.has(selected)?selected:chosen.at(-1)?.key;
    host.setAttribute('data-size',chosen.at(-1)?.message.size||'read');host.hidden=false;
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
    dispose(){disposed=true;for(const v of windows.values())v.view.dispose();windows.clear();queue.clearAll();host.replaceChildren();host.hidden=true;},
  };
}
