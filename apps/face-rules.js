/* Which face page shows (face-pages spec section 2 as amended by section 8.3). Pure: no DOM, no clock reads.
 * The same function runs in the editor (site/face-model.js) and the server (face.py); tests/fixtures/face/rules
 * pins all three to identical results.
 *
 * activePage(face, time, presence, latch) -> {page, asleep, why, nextLatch, nextBoundary}
 *   face      a schema-2 document (pages + rules); a schema-1 document is one Home page with no rules.
 *   time      {valid, day, minute}: the Mirror's local wall clock in its own IANA zone (localClock below).
 *             valid false (clock not credible yet): Home, schedules inactive.
 *   presence  {signal: 'present'|'absent'|'unknown', eventMs, nowMs, generation}: eventMs is the monotonic time of
 *             the last proven motion event (null when unknown), nowMs the monotonic now, generation the
 *             daemon/source generation the event belongs to.
 *   latch     the previous nextLatch, or null: {generation, eventMs, deadlineMs} (holding while nowMs < deadlineMs).
 *
 * Rules (8.3): intervals are [start, end). Overnight ranges match today's start-day when minute >= start, or
 * yesterday's start-day (Sunday wraps to Saturday) when minute < end. First matching window wins. Motion: ONE
 * hold per event, deadline = eventMs + holdS; polls that report the same event never extend it; unknown never
 * creates or refreshes a latch; an earlier proven event keeps only its original unexpired deadline; a new
 * generation drops the latch. Precedence: sleep (asleep, stable underlying page = window else Home, no motion)
 * unless wakeOnMotion and latched (then motion page > window > Home); else motion page > window > Home.
 * nextBoundary: whole minutes from `time` to the next minute at which the schedule (sleep or first window)
 * changes, null when nothing is scheduled within a week. */
export const DAY_MINUTES=1440,WEEK_MINUTES=7*DAY_MINUTES;
/** The same event seen through two polls may differ by clock granularity; a newer event must be this much later. */
export const EVENT_TOLERANCE_MS=250;
/** Before this the kiosk clock is not credible (no RTC, no time sync yet): schedules stay inactive. */
export const CLOCK_FLOOR_MS=Date.UTC(2026,0,1);
export const HOME='home';

export const minuteOf=hhmm=>{const m=/^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(hhmm??'');return m?Number(m[1])*60+Number(m[2]):null;};

/** Does a {start, end, days} range contain (day, minute)? */
export function inRange(range,day,minute){
  const start=minuteOf(range.start),end=minuteOf(range.end);
  if(start===null||end===null||start===end)return false;
  if(start<end)return range.days.includes(day)&&minute>=start&&minute<end;
  return (minute>=start&&range.days.includes(day))||(minute<end&&range.days.includes((day+6)%7));
}

const pageIds=face=>Array.isArray(face?.pages)?face.pages.map(p=>p.id):[HOME];
const rulesOf=face=>face?.schema===2&&face.rules?face.rules:null;
function scheduled(rules,day,minute){
  const sleep=!!rules?.sleep?.enabled&&inRange(rules.sleep,day,minute);
  const index=(rules?.windows??[]).findIndex(w=>inRange(w,day,minute));
  return {sleep,index};
}

/** Is the latch holding at monotonic now? */
export const latchActive=(latch,nowMs)=>!!latch&&Number.isFinite(nowMs)&&nowMs<latch.deadlineMs;
/** Advance the motion latch for one evaluation (pure). The returned latch may be expired: it remembers the
 *  last proven event so repeated polls of it never extend the hold. */
export function stepLatch(latch,presence,holdS){
  const now=presence?.nowMs,gen=presence?.generation??null;
  // An expired latch is kept (not active) so the same event, re-polled with jitter, cannot start a second hold.
  let next=latch&&latch.generation===gen?latch:null;
  const signal=presence?.signal,event=presence?.eventMs;
  if((signal==='present'||signal==='absent')&&Number.isFinite(event)&&Number.isFinite(now)&&Number.isFinite(holdS)){
    const deadline=event+holdS*1000;
    if(deadline>now&&(!next||event>next.eventMs+EVENT_TOLERANCE_MS))next={generation:gen,eventMs:event,deadlineMs:deadline};
  }
  return next;
}

export function activePage(face,time,presence,latch=null){
  const ids=pageIds(face),home=ids[0]??HOME,rules=rulesOf(face);
  const motionPage=rules?.motion?.page&&ids.includes(rules.motion.page)&&rules.motion.page!==home?rules.motion.page:null;
  const wake=!!rules?.sleep?.enabled&&rules.sleep.wakeOnMotion===true;
  const nextLatch=rules?stepLatch(latch,presence,rules.motion?.holdS??60):null;
  const latched=latchActive(nextLatch,presence?.nowMs);
  if(!time||time.valid===false||!Number.isInteger(time.day)||!Number.isInteger(time.minute))
    return {page:home,asleep:false,why:'clock',nextLatch,nextBoundary:null};
  const now=scheduled(rules,time.day,time.minute);
  const win=now.index>=0&&ids.includes(rules.windows[now.index].page)?rules.windows[now.index].page:null;
  const result=(page,asleep,why)=>({page,asleep,why,nextLatch,nextBoundary:nextBoundary(rules,time.day,time.minute)});
  if(now.sleep&&!(wake&&latched))return result(win??home,true,'sleep');
  if(motionPage&&latched)return result(motionPage,false,'motion');
  if(win)return result(win,false,'window');
  return result(home,false,now.sleep?'wake':'home');
}

/** Minutes until the schedule next changes, scanning one week ahead; null when it never changes. */
export function nextBoundary(rules,day,minute){
  if(!rules||(!rules.sleep?.enabled&&!(rules.windows?.length)))return null;
  const key=(d,m)=>{const s=scheduled(rules,d,m);return s.sleep+'|'+s.index;};
  const here=key(day,minute);
  for(let k=1;k<=WEEK_MINUTES;k++){
    const t=day*DAY_MINUTES+minute+k,d=Math.floor(t/DAY_MINUTES)%7,m=t%DAY_MINUTES;
    if(key(d,m)!==here)return k;
  }
  return null;
}

/** The Mirror's local clock: {valid, day, minute, zone}. Uses the kiosk's own zone unless one is given (tests). */
export function localClock(epochMs,timeZone){
  const zone=timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  if(!Number.isFinite(epochMs))return {valid:false,day:null,minute:null,zone};
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    .formatToParts(new Date(epochMs)).map(p=>[p.type,p.value]));
  const day=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday),minute=Number(parts.hour)%24*60+Number(parts.minute);
  return {valid:epochMs>=CLOCK_FLOOR_MS&&day>=0,day,minute,zone};
}
