/* Which face page shows (face-pages spec section 2 as amended by section 8.3). Pure: no DOM, no clock reads.
 * The same function runs in the editor (site/face-model.js) and the server (face.py); the shared vectors in
 * tests/fixtures/face/rules pin all three to identical results (tests/face-rules.test.js).
 *
 * activePage(face, localTime, presence, latch) -> {page, asleep, why, nextLatch, nextBoundary}
 *   face       a schema-2 document (pages + rules); a schema-1 document is one Home page with no rules.
 *   localTime  {epochS, tz, day, minute, clockValid}: the Mirror's wall clock in its own IANA zone (localClock).
 *              clockValid false: sleep and windows are inactive (Home, why "clock", nextBoundary null); motion,
 *              which runs on the monotonic clock, still applies.
 *   presence   {state: 'present'|'absent'|'unknown', monoS, generation, lastMotionAgeS?, eventMonoS?}: monoS is
 *              the monotonic now, the event is eventMonoS or monoS - lastMotionAgeS, generation the daemon/source
 *              generation the event belongs to.
 *   latch      the previous nextLatch, or null: {generation, eventMonoS, deadlineMonoS}.
 *
 * Rules (8.3): intervals are [start, end). Overnight ranges match today's start-day when minute >= start, or
 * yesterday's start-day (Sunday wraps to Saturday) when minute < end. First matching window wins; no catch-up.
 * Motion: ONE hold per event, deadline = event + holdS (exclusive). Only `present` with a past event creates a
 * latch; an event within EVENT_SAME_S of the latched one is the same event and never extends it; unknown/absent
 * keep an unexpired latch and never create or refresh one; a new generation drops it; expired -> null. The latch
 * is tracked even when no rule uses it. Precedence: sleep (asleep on the stable underlying page: window else Home,
 * no motion) unless wakeOnMotion and latched (then motion page > window > Home); else motion page > window > Home.
 * nextBoundary: whole local minutes to the next start or end edge of enabled sleep or any window (an edge at
 * this very minute counts a week later); null when there is none or the clock is not valid. */
export const DAY_MINUTES=1440,WEEK_MINUTES=7*DAY_MINUTES;
/** An event at most this much after the latched one is the same event re-polled (vectors: "within 1 s"). */
export const EVENT_SAME_S=1;
/** Before this the kiosk clock is not credible (no RTC, no time sync yet): schedules stay inactive. */
export const CLOCK_FLOOR_MS=Date.UTC(2026,0,1);
export const HOME='home';
const DEFAULT_HOLD_S=60;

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

/** Is the latch holding at monotonic now (seconds)? */
export const latchActive=(latch,monoS)=>!!latch&&Number.isFinite(monoS)&&monoS<latch.deadlineMonoS;

/** Advance the motion latch for one evaluation (pure). */
export function stepLatch(latch,presence,holdS=DEFAULT_HOLD_S){
  const now=presence?.monoS,gen=presence?.generation??null;
  if(!Number.isFinite(now))return null;
  let next=latch&&latch.generation===gen&&now<latch.deadlineMonoS?latch:null;
  if(presence.state!=='unknown'&&Number.isFinite(holdS)){
    const event=Number.isFinite(presence.eventMonoS)?presence.eventMonoS:Number.isFinite(presence.lastMotionAgeS)?now-presence.lastMotionAgeS:null;
    if(event!==null&&event<=now&&event+holdS>now&&(!next||event>next.eventMonoS+EVENT_SAME_S))
      next={generation:gen,eventMonoS:event,deadlineMonoS:event+holdS};
  }
  return next?{...next}:null;
}

export function activePage(face,localTime,presence,latch=null){
  const ids=pageIds(face),home=ids[0]??HOME,rules=rulesOf(face);
  const motionPage=rules?.motion?.page&&ids.includes(rules.motion.page)?rules.motion.page:null; // any page, Home included (spec 8.9): why stays 'motion'
  const nextLatch=stepLatch(latch,presence,rules?.motion?.holdS??DEFAULT_HOLD_S);
  const latched=latchActive(nextLatch,presence?.monoS);
  const valid=!!localTime&&localTime.clockValid!==false&&Number.isInteger(localTime.day)&&Number.isInteger(localTime.minute);
  if(!valid)return motionPage&&latched?{page:motionPage,asleep:false,why:'motion',nextLatch,nextBoundary:null}
    :{page:home,asleep:false,why:'clock',nextLatch,nextBoundary:null};
  const {day,minute}=localTime;
  const sleep=!!rules?.sleep?.enabled&&inRange(rules.sleep,day,minute);
  const hit=(rules?.windows??[]).find(w=>ids.includes(w.page)&&inRange(w,day,minute));
  const result=(page,asleep,why)=>({page,asleep,why,nextLatch,nextBoundary:nextBoundary(rules,day,minute)});
  const woken=!!rules?.sleep?.wakeOnMotion&&latched;
  if(sleep&&!woken)return result(hit?.page??home,true,'sleep');
  if(motionPage&&latched)return result(motionPage,false,'motion');
  if(hit)return result(hit.page,false,'window');
  return result(home,false,'home');
}

/** Local minutes to the next edge (start or end) of enabled sleep or any window; null when there is none. */
export function nextBoundary(rules,day,minute){
  const ranges=[...(rules?.sleep?.enabled?[rules.sleep]:[]),...(rules?.windows??[])];
  const now=day*DAY_MINUTES+minute;let best=null;
  for(const r of ranges){
    const start=minuteOf(r.start),end=minuteOf(r.end);if(start===null||end===null||start===end)continue;
    for(const d of r.days){
      for(const t of [d*DAY_MINUTES+start,(d+(end<start?1:0))*DAY_MINUTES+end]){
        const k=((t-now)%WEEK_MINUTES+WEEK_MINUTES)%WEEK_MINUTES||WEEK_MINUTES;
        if(best===null||k<best)best=k;
      }
    }
  }
  return best;
}

/** The Mirror's local clock in the vector shape: {epochS, tz, day, minute, clockValid}. The kiosk's own zone
 *  unless one is given (tests). */
export function localClock(epochMs,timeZone){
  const tz=timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  if(!Number.isFinite(epochMs))return {epochS:null,tz,day:null,minute:null,clockValid:false};
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:tz,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    .formatToParts(new Date(epochMs)).map(p=>[p.type,p.value]));
  const day=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday),minute=Number(parts.hour)%24*60+Number(parts.minute);
  return {epochS:Math.floor(epochMs/1000),tz,day,minute,clockValid:epochMs>=CLOCK_FLOOR_MS&&day>=0};
}
