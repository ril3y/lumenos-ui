/* Clock projection model (clock contract v1, mirror-notes/contracts/clock-v1.md "Clock -> renderer and dim").
 *
 * Input: /api/display's `clock` member, as control projects it from the clock service:
 *   null (no clock component) | {schema:1, now_boot_ms, health:{fresh, age_ms}, state:{...state.json}}
 * plus the renderer's own performance.now() taken when the request STARTED.
 *
 * Time: the renderer never compares kernel BOOTTIME with performance.now. A running timer's deadline is mapped as
 *   local_deadline = request_started + (deadline_boot_ms - now_boot_ms)
 * Using the request START is conservative (earlier). The first mapping for (boot_id, generation, timer id, timer
 * revision) is retained and only ever lowered, so a delayed or replayed response, a reconnect or a page change can
 * never extend a timer. A new revision (pause, extend) maps afresh. The daemon fires; the renderer only shows.
 *
 * Health: a stale heartbeat (health.fresh false), a missing clock or a malformed projection makes the view
 * 'unavailable'; a ringing alert is then shown as "alarm service not responding" and never ACKed as shown.
 * Pure and deterministic: no DOM, timers injected by the caller. */
export const MAX_TIMERS=16, LABEL_MAX=40;
const HEX32=/^[0-9a-f]{32}$/, BOOT_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMER_ID=/^t_[0-9a-f]{32}$/, ALARM_ID=/^a_[0-9a-f]{32}$/, RING_ID=/^r_[0-9a-f]{32}$/;
const TIMER_STATES=['running','paused','ringing','stopped','expired'];
const TIME_STATES=['waiting_for_time','trusted','holdover','uncertain'];
const isInt=v=>Number.isSafeInteger(v)&&v>=0;
const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
// Printable, no control or bidi formatting characters, <= 40 UTF-8 bytes (the contract's label rule).
const BAD_CHARS=/[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/;
function label(v){
  if(v===undefined||v===null||v==='')return '';
  if(typeof v!=='string'||BAD_CHARS.test(v)||new TextEncoder().encode(v).length>LABEL_MAX)throw Error('label');
  return v.trim();
}

/* A validated, normalised copy of the projection, or null with a reason. Never throws. */
export function parseClock(raw){
  try{
    if(raw===null||raw===undefined)return {ok:false,reason:'absent'};
    if(!isObj(raw)||raw.schema!==1||!isInt(raw.now_boot_ms)||!isObj(raw.health)||!isObj(raw.state))throw Error('shape');
    const h=raw.health,s=raw.state;
    if(typeof h.fresh!=='boolean'||!isInt(h.age_ms))throw Error('health');
    if(s.schema!==1||!BOOT_ID.test(s.boot_id)||!HEX32.test(s.generation)||!isInt(s.revision)||!isInt(s.observed_boot_ms))throw Error('state');
    if(!isObj(s.time)||!TIME_STATES.includes(s.time.state))throw Error('time');
    const zone=typeof s.time.zone==='string'&&s.time.zone.length<=64?s.time.zone:'';
    let next=null;
    if(s.next_alarm!==null&&s.next_alarm!==undefined){
      const n=s.next_alarm;
      if(!isObj(n)||!ALARM_ID.test(n.id)||typeof n.local!=='string'||n.local.length>40||typeof n.utc!=='string'||n.utc.length>40)throw Error('next_alarm');
      next={id:n.id,local:n.local,utc:n.utc,zone:typeof n.zone==='string'?n.zone.slice(0,64):zone,offset:typeof n.offset==='string'?n.offset.slice(0,8):''};
    }
    if(!Array.isArray(s.timers)||s.timers.length>MAX_TIMERS)throw Error('timers');
    const ids=new Set();
    const timers=s.timers.map(t=>{
      if(!isObj(t)||!TIMER_ID.test(t.id)||ids.has(t.id)||!TIMER_STATES.includes(t.state)||!isInt(t.duration_ms)||!isInt(t.remaining_ms)||
         !(t.deadline_boot_ms===null||isInt(t.deadline_boot_ms))||typeof t.audible!=='boolean')throw Error('timer');
      if(t.state==='running'&&t.deadline_boot_ms===null)throw Error('timer deadline');
      ids.add(t.id);
      return {id:t.id,label:label(t.label),state:t.state,duration_ms:t.duration_ms,remaining_ms:t.remaining_ms,
        deadline_boot_ms:t.deadline_boot_ms,audible:t.audible,revision:isInt(t.revision)?t.revision:null};
    });
    let ringing=null;
    if(s.ringing!==null&&s.ringing!==undefined){
      const r=s.ringing;
      if(!isObj(r)||!RING_ID.test(r.ring_id)||!Array.isArray(r.occurrences)||r.occurrences.length<1||r.occurrences.length>16||
         !isInt(r.started_boot_ms)||!isInt(r.stop_boot_ms))throw Error('ringing');
      const occurrences=r.occurrences.map(o=>{
        if(!isObj(o)||!['alarm','timer'].includes(o.kind)||!(o.kind==='alarm'?ALARM_ID:TIMER_ID).test(o.id))throw Error('occurrence');
        return {kind:o.kind,id:o.id,label:label(o.label)};
      });
      ringing={ring_id:r.ring_id,occurrences,started_boot_ms:r.started_boot_ms,stop_boot_ms:r.stop_boot_ms};
    }
    const st=isObj(s.settings)?s.settings:{};
    const act=v=>['snooze','stop','none'].includes(v)?v:null;
    const settings={wakeword_stops:st.wakeword_stops===true,tap:act(st.tap),hold:act(st.hold)};
    return {ok:true,clock:{settings,now_boot_ms:raw.now_boot_ms,fresh:h.fresh,age_ms:h.age_ms,boot_id:s.boot_id,generation:s.generation,
      revision:s.revision,time_state:s.time.state,zone,next_alarm:next,timers,ringing}};
  }catch(e){return {ok:false,reason:'malformed'};}
}

/* Stateful model: feed it each poll, ask it for a view at a local time. */
export function createClockModel(){
  let clock=null,reason='absent';
  const mapped=new Map();            // key -> local deadline (ms, performance.now time base)
  const keyOf=(c,t)=>JSON.stringify([c.boot_id,c.generation,t.id,t.revision,t.deadline_boot_ms]);
  return {
    update(raw,requestStarted){
      const parsed=parseClock(raw);
      if(!parsed.ok){clock=null;reason=parsed.reason;return;}
      const c=parsed.clock;
      if(clock&&(clock.boot_id!==c.boot_id||clock.generation!==c.generation))mapped.clear();   // new daemon life
      const live=new Set();
      for(const t of c.timers){
        if(t.state!=='running')continue;
        const key=keyOf(c,t);live.add(key);
        const fresh=requestStarted+(t.deadline_boot_ms-c.now_boot_ms);
        mapped.set(key,mapped.has(key)?Math.min(mapped.get(key),fresh):fresh);
      }
      for(const key of [...mapped.keys()])if(!live.has(key))mapped.delete(key);
      clock=c;reason=null;
    },
    unavailable(why='unreachable'){clock=null;reason=why;},
    view(now){
      if(!clock)return {health:reason==='absent'?'absent':'unavailable',timeState:null,nextAlarm:null,timers:[],ringing:null};
      const timers=clock.timers.filter(t=>t.state!=='stopped'&&t.state!=='expired').map(t=>{
        let remaining=t.remaining_ms;
        if(t.state==='running')remaining=Math.max(0,mapped.get(keyOf(clock,t))-now);
        if(t.state==='ringing')remaining=0;
        return {id:t.id,label:t.label,state:t.state,remainingMs:remaining,durationMs:t.duration_ms,audible:t.audible};
      });
      return {health:clock.fresh?'ok':'unavailable',settings:clock.settings,timeState:clock.time_state,zone:clock.zone,nextAlarm:clock.next_alarm,timers,
        ringing:clock.ringing?{...clock.ringing,boot_id:clock.boot_id,generation:clock.generation,revision:clock.revision}:null};
    },
  };
}

/* Display text helpers (also used by tests). */
export function formatRemaining(ms){
  const total=Math.ceil(Math.max(0,ms)/1000),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=total%60;
  const pad=n=>String(n).padStart(2,'0');
  return h?`${h}:${pad(m)}:${pad(s)}`:`${m}:${pad(s)}`;
}
/* What to tell the person at the Mirror while it rings (Riley's rule: a sound always has a message saying
 * what it is and what to do). Only actions that are actually configured are offered. */
export function ringingHelp(settings){
  const s=settings||{},parts=[];
  if(s.tap==='snooze'&&s.hold==='stop')parts.push('Press the button to snooze, hold it to stop');
  else if(s.tap==='stop'||s.hold==='stop')parts.push(s.tap==='stop'?'Press the button to stop':'Hold the button to stop');
  else if(s.tap==='snooze'||s.hold==='snooze')parts.push(s.tap==='snooze'?'Press the button to snooze':'Hold the button to snooze');
  if(s.wakeword_stops)parts.push(parts.length?'or say \u201cHey Lumen\u201d to stop':'Say \u201cHey Lumen\u201d to stop');
  return parts.length?parts.join(', ')+'.':'Stop it from the Mirror\u2019s settings page.';
}
export function ringingTitle(r){
  const alarms=r.occurrences.filter(o=>o.kind==='alarm'),timers=r.occurrences.filter(o=>o.kind==='timer');
  const named=r.occurrences.map(o=>o.label).filter(Boolean);
  if(named.length===1)return named[0];
  if(alarms.length&&!timers.length)return alarms.length===1?'Alarm':`${alarms.length} alarms`;
  if(timers.length&&!alarms.length)return timers.length===1?"Time's up":`${timers.length} timers done`;
  return 'Alarm and timer';
}
