/* Clock surfaces (clock contract v1): the next-alarm glyph, a timers panel and the protected ringing alert.
 *
 * - Glyph: "⏰ 7:00 AM" in the bottom safe margin, left of the mic glyph, only while an alarm is armed. When the
 *   clock is waiting for trusted time it says so instead ("⏰ waiting for time"): an alarm is held, not armed.
 * - Timers: one panel listing every live clock timer (never several competing Main entries). Running timers
 *   count down locally at 1 Hz from the model's conservatively mapped deadline; paused show their remaining time.
 * - Ringing: a protected platform surface above agent cards, toasts and Stage, below the privacy (mic) glyph.
 *   It is not a display card: dismiss/DELETE and regions-v2 retirement cannot remove it; only the clock's state
 *   ends it. It always says what is ringing and what stops it (Riley: no sound without a message).
 *
 * ACK (POST /api/display/clock-ack): {schema:1, boot_id, generation, ring_id, revision, shown}. shown:true only
 * after two animation frames following the paint of that exact ring at that state revision, the document visible
 * and the display known awake; re-sent every ACTIVE_MS while ringing. A stale clock, a hidden document or an
 * unpainted commit sends shown:false. Nothing is sent when nothing rings. */
import {el} from './components.js';
import {createClockModel,formatRemaining,ringingTitle,ringingHelp} from './clock-state.js';
export const CLOCK_ACK_URL='/api/display/clock-ack',ACTIVE_MS=1000,FALLBACK_MS=300,TICK_MS=1000,TIMER_ROWS=3;

export async function postClockAck(body,{fetchImpl=fetch,timeoutMs=1500}={}){
  const pending=new AbortController(),timeout=setTimeout(()=>pending.abort(),timeoutMs);
  try{
    const response=await fetchImpl(CLOCK_ACK_URL,{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},
      body:JSON.stringify(body),credentials:'omit',cache:'no-store',signal:pending.signal});
    return !!response?.ok;
  }catch{return false;}
  finally{clearTimeout(timeout);}
}

/* ACK timing for the ringing surface, same discipline as the voice ACK (apps/voice-ack.js). */
/* isCurrent(ref): rechecked after paint and on EVERY heartbeat (not just at render): the exact ring is still the current
 * alert, its health is unexpired, and the alert is actually unobstructed on glass. */
export function createClockAck({send,isVisible=()=>true,isCurrent=()=>true,frame=cb=>requestAnimationFrame(cb),setTimer=setTimeout,clearTimer=clearTimeout}){
  let drawn=null,pending=null,token=0,beat=null,fallback=null,stopped=false;
  const same=(a,b)=>a&&b&&a.boot_id===b.boot_id&&a.generation===b.generation&&a.ring_id===b.ring_id&&a.revision===b.revision;
  function emit(){
    clearTimer(beat);beat=null;
    if(stopped||!drawn)return;
    // A pending commit for the same ring that takes the alert off glass caps the confirmation at once.
    const shown=drawn.shown&&drawn.painted&&isVisible()===true&&isCurrent(drawn)===true&&!(same(pending,drawn)&&!pending.shown);
    send({schema:1,boot_id:drawn.boot_id,generation:drawn.generation,ring_id:drawn.ring_id,revision:drawn.revision,shown});
    beat=setTimer(emit,ACTIVE_MS);
  }
  function land(id,painted){
    if(id!==token||!pending||(drawn&&drawn.id===id&&(drawn.painted||!painted)))return;
    if(painted){clearTimer(fallback);fallback=null;}
    drawn={...pending,id,painted};emit();
  }
  return {
    /* ring: null (nothing ringing) or {boot_id, generation, ring_id, revision, shown:bool} for what was just committed. */
    committed(ring){
      if(stopped)return;
      const id=++token;
      if(!ring){
        // The ring ended or became invalid: one shown:false for the last exact tuple, then forget it.
        const lastDrawn=drawn;pending=null;drawn=null;clearTimer(beat);beat=null;clearTimer(fallback);fallback=null;
        if(lastDrawn)send({schema:1,boot_id:lastDrawn.boot_id,generation:lastDrawn.generation,ring_id:lastDrawn.ring_id,revision:lastDrawn.revision,shown:false});
        return;
      }
      pending={boot_id:ring.boot_id,generation:ring.generation,ring_id:ring.ring_id,revision:ring.revision,shown:ring.shown===true};
      clearTimer(fallback);fallback=setTimer(()=>land(id,false),FALLBACK_MS);
      frame(()=>frame(()=>land(id,true)));
      if(drawn&&same(drawn,pending)&&drawn.shown&&!pending.shown)emit();
    },
    visibility(){if(pending)this.committed(pending);},
    last(){if(!drawn)return null;const {id,...rest}=drawn;return rest;},
    stop(){stopped=true;clearTimer(beat);clearTimer(fallback);},
  };
}

/* The ringing body is confirmed visible only when nothing above it paints at the centre of its title and help. Every
 * element stacked above the alert at that point is examined: an empty layer container (transparent, no own text or
 * image) does not count; anything with a background, its own text, an image/canvas/svg/video does. Overlays are
 * pointer-events:none, so for the probe every element is made hit-testable by one temporary rule, removed in the same
 * task (no paint happens in between). */
const PAINTS_TAGS=new Set(['IMG','VIDEO','CANVAS','svg','SVG','IFRAME','PICTURE']);
function paints(e){
  const cs=getComputedStyle(e);
  if(cs.visibility==='hidden'||Number(cs.opacity)===0)return false;
  if(PAINTS_TAGS.has(e.tagName))return true;
  if(cs.backgroundImage!=='none')return true;
  const bg=cs.backgroundColor.match(/[\d.]+/g);
  if(bg&&(bg.length<4||Number(bg[3])>0)&&cs.backgroundColor!=='transparent')return true;
  if(cs.borderStyle!=='none'&&parseFloat(cs.borderWidth)>0)return true;
  return [...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim());
}
export function domUnobstructed(ring){
  const doc=ring.ownerDocument;
  const parts=[...ring.querySelectorAll('.clock-ring-title,.clock-ring-help')].filter(e=>e.getClientRects().length);
  if(!parts.length)return false;
  const probe=doc.createElement('style');probe.textContent='*{pointer-events:auto!important}';
  doc.head.append(probe);
  try{
    return parts.every(e=>{
      const b=e.getBoundingClientRect(),stack=doc.elementsFromPoint(b.x+b.width/2,b.y+b.height/2);
      const at=stack.findIndex(n=>ring.contains(n));
      return at>=0&&!stack.slice(0,at).some(paints);
    });
  }finally{probe.remove();}
}
const timerText=t=>t.state==='ringing'?'Done':t.state==='waiting_for_time'?'waiting for the time':t.state==='interrupted'?'interrupted'
  :formatRemaining(t.remainingMs)+(t.state==='paused'?' paused':'');

const glyphText=v=>{
  if(v.health!=='ok')return null;
  if(v.timeState==='waiting_for_time'||v.timeState==='uncertain')return v.nextAlarm?'⏰ waiting for the time':null;
  return v.nextAlarm?`⏰ ${v.nextAlarm.local}`:null;
};

export function createClockOverlay({host,reporter=null,model=createClockModel(),now=()=>performance.now(),
  setTimer=setTimeout,clearTimer=clearTimeout,isVisible=()=>document.visibilityState!=='hidden',voiceReady=()=>false,
  unobstructed=domUnobstructed}){
  const glyph=el('div',{class:'clock-glyph',hidden:true,'aria-live':'polite'});
  const timers=el('div',{class:'clock-timers',hidden:true,'aria-label':'Timers'});
  const kicker=el('div',{class:'clock-ring-kicker'}),title=el('div',{class:'clock-ring-title'}),help=el('div',{class:'clock-ring-help'});
  const ring=el('div',{class:'clock-ring',hidden:true,role:'alert'},[el('div',{class:'clock-ring-body'},[kicker,title,help])]);
  const more=el('div',{class:'clock-timers-more',hidden:true});
  host.replaceChildren(el('div',{class:'clock-canvas'},[timers,glyph,ring]));
  timers.append(more);
  host.classList.add('clock-layer');
  let tick=null,last=null,rows=new Map();

  function renderTimers(all){
    timers.hidden=!all.length;
    // Ringing first, then soonest to finish; at most TIMER_ROWS rows, the rest summarised.
    const held=t=>t.state==='paused'||t.state==='waiting_for_time'||t.state==='interrupted';
    const order=t=>t.state==='ringing'?-1:held(t)?1e15+(t.remainingMs??0):t.remainingMs;
    const list=[...all].sort((a,b)=>order(a)-order(b)).slice(0,TIMER_ROWS);
    more.hidden=all.length<=TIMER_ROWS;more.textContent=`+${all.length-TIMER_ROWS} more`;
    const keep=new Set();
    for(const t of list){
      keep.add(t.id);
      let row=rows.get(t.id);
      if(!row){
        row={node:el('div',{class:'clock-timer'}),label:el('span',{class:'clock-timer-label'}),time:el('span',{class:'clock-timer-time'}),
             bar:el('span',{class:'clock-timer-bar'},[el('span',{class:'clock-timer-fill'})])};
        row.node.append(row.label,row.time,row.bar);rows.set(t.id,row);
      }
      timers.insertBefore(row.node,more);        // keep the sorted order
      row.node.dataset.state=t.state;
      row.label.textContent=t.label||'Timer';
      row.time.textContent=timerText(t);
      const frac=t.durationMs>0&&t.remainingMs!==null?Math.min(1,Math.max(0,t.remainingMs/t.durationMs)):0;
      row.bar.firstChild.style.transform=`scaleX(${frac.toFixed(4)})`;
    }
    for(const [id,row] of rows)if(!keep.has(id)){row.node.remove();rows.delete(id);}
  }

  /* Shrink the title (never the DTO's label limit) until kicker + title + help fit inside the protected area at the
   * current text scale; floor 0.25 of 120 px = 30 px, above the 28 px readability floor. */
  const FIT_MIN=0.25,FIT_STEP=0.88,FIT_MARGIN=40;
  function fitRing(){
    const body=ring.firstChild;let fit=1;
    title.style.setProperty('--fit','1');
    if(ring.hidden||!ring.getClientRects().length)return;
    const room=()=>ring.getBoundingClientRect().height-2*FIT_MARGIN;
    const fits=()=>body.scrollHeight<=room()&&title.scrollWidth<=title.clientWidth+1;
    while(!fits()&&fit>FIT_MIN){fit=Math.max(FIT_MIN,fit*FIT_STEP);title.style.setProperty('--fit',fit.toFixed(3));}
  }

  function render(){
    const v=model.view(now());last=v;
    const g=glyphText(v);glyph.hidden=!g;glyph.textContent=g||'';
    renderTimers(v.health==='ok'?v.timers:[]);
    let ack=null;
    if(v.ringing&&v.health==='ok'){
      ring.hidden=false;ring.dataset.state='ringing';
      kicker.textContent=v.ringing.occurrences.some(o=>o.kind==='alarm')?'Alarm':'Timer';
      const words=ringingTitle(v.ringing),guide=ringingHelp(v.settings,{voiceReady:voiceReady()===true});
      if(title.textContent!==words||help.textContent!==guide){title.textContent=words;help.textContent=guide;fitRing();}
      ack={...v.ringing,shown:isVisible()};
    }else if(v.health==='unavailable'&&(ring.dataset.state==='ringing'||ring.dataset.state==='unavailable')){
      // The alert was up and the clock stopped answering: say so, never confirm it as shown.
      kicker.textContent='Alarm';
      if(title.textContent!=='Alarm service not responding'){title.textContent='Alarm service not responding';help.textContent='The sound stops by itself within a few seconds.';fitRing();}
      ring.dataset.state='unavailable';
    }else{
      ring.hidden=true;ring.dataset.state='';
    }
    if(reporter){
      if(ack)reporter.committed(ack);
      else if(ring.dataset.state==='unavailable'&&reporter.last())reporter.committed({...reporter.last(),shown:false});
      else reporter.committed(null);
    }
    schedule(v);
  }

  function schedule(v){
    clearTimer(tick);tick=null;
    const live=v.health==='ok'&&(v.ringing||v.timers.some(t=>t.state==='running'));
    if(live&&isVisible())tick=setTimer(render,TICK_MS);     // 1 Hz, and only while something moves and is seen
  }

  return {
    /* raw: the poll's display.clock (undefined from an older control = absent); started: performance.now() at the
     * request start. */
    apply(raw,started){model.update(raw===undefined?null:raw,started);render();},
    unavailable(){model.unavailable();render();},
    visibility(){render();reporter?.visibility();},
    refit(){fitRing();},          // text scale changed
    view(){return last;},
    /* For the ACK reporter, at paint and every heartbeat: this exact ring is the current healthy alert, on glass and
     * not covered by anything (an open voice modal, for instance). */
    confirms(ref){return model.current(ref,now())===true&&!ring.hidden&&ring.dataset.state==='ringing'&&unobstructed(ring)===true;},
    stop(){clearTimer(tick);reporter?.stop();},
  };
}
