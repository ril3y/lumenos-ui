import test from 'node:test';
import assert from 'node:assert/strict';
import {activePage,inRange,nextBoundary,stepLatch,localClock,minuteOf,CLOCK_FLOOR_MS} from '../apps/face-rules.js';

const page=id=>({id,name:id,containers:[]});
function face(rules={}){
  return {schema:2,pages:[page('home'),page('morning'),page('motion'),page('evening')],rules:{
    sleep:{enabled:false,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},windows:[],
    motion:{page:null,holdS:60,fadeInMs:600,fadeOutMs:1500},...rules}};
}
const at=(day,hhmm)=>({valid:true,day,minute:minuteOf(hhmm)});
const none={signal:'unknown',eventMs:null,nowMs:0,generation:'g1'};
const pick=(f,t,p=none,l=null)=>{const r=activePage(f,t,p,l);return [r.page,r.asleep,r.why];};

test('[start,end) same-day windows; first matching window wins; Home otherwise',()=>{
  const f=face({windows:[{page:'morning',start:'09:00',end:'10:00',days:[1,2,3,4,5]},{page:'evening',start:'09:30',end:'11:00',days:[1]}]});
  assert.deepEqual(pick(f,at(1,'08:59')),['home',false,'home']);
  assert.deepEqual(pick(f,at(1,'09:00')),['morning',false,'window']);
  assert.deepEqual(pick(f,at(1,'09:45')),['morning',false,'window'],'overlap: first in list order');
  assert.deepEqual(pick(f,at(1,'10:00')),['evening',false,'window'],'end is exclusive');
  assert.deepEqual(pick(f,at(0,'09:30')),['home',false,'home'],'Sunday not listed');
});

test('overnight ranges match by the day they START; Sunday wraps to Saturday',()=>{
  const r={start:'22:30',end:'06:30',days:[6]};          // Saturday night only
  assert.equal(inRange(r,6,minuteOf('22:30')),true);
  assert.equal(inRange(r,6,minuteOf('22:29')),false);
  assert.equal(inRange(r,0,minuteOf('00:00')),true,'Sunday morning belongs to Saturday night');
  assert.equal(inRange(r,0,minuteOf('06:29')),true);assert.equal(inRange(r,0,minuteOf('06:30')),false);
  assert.equal(inRange(r,6,minuteOf('03:00')),false,'Saturday early morning belongs to Friday night');
  const sun={start:'23:00',end:'01:00',days:[0]};
  assert.equal(inRange(sun,1,minuteOf('00:30')),true,'Sunday night runs into Monday');
  assert.equal(inRange({start:'23:00',end:'01:00',days:[6]},0,minuteOf('00:59')),true,'Saturday night into Sunday (6 = yesterday of 0)');
  assert.equal(inRange({start:'00:00',end:'23:59',days:[3]},3,minuteOf('23:59')),false);
  assert.equal(inRange({start:'00:00',end:'00:00',days:[3]},3,0),false,'start == end never matches');
});

test('midnight: a range ending at 00:00 is overnight and ends exactly at midnight',()=>{
  const f=face({windows:[{page:'evening',start:'20:00',end:'00:00',days:[5]}]});
  assert.deepEqual(pick(f,at(5,'23:59')),['evening',false,'window']);
  assert.deepEqual(pick(f,at(6,'00:00')),['home',false,'home']);
  assert.equal(activePage(f,at(5,'23:59'),none).nextBoundary,1);
});

test('sleep hides the face with a stable underlying page: window, else Home, never motion',()=>{
  const f=face({sleep:{enabled:true,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},
    windows:[{page:'evening',start:'22:00',end:'23:00',days:[2]}],motion:{page:'motion',holdS:60,fadeInMs:600,fadeOutMs:1500}});
  const present={signal:'present',eventMs:1000,nowMs:2000,generation:'g1'};
  assert.deepEqual(pick(f,at(2,'22:45'),present),['evening',true,'sleep']);
  assert.deepEqual(pick(f,at(2,'23:15'),present),['home',true,'sleep']);
  assert.deepEqual(pick(f,at(3,'06:30'),present),['motion',false,'motion'],'awake again: motion wins');
  const off=structuredClone(f);off.rules.sleep.enabled=false;
  assert.deepEqual(pick(off,at(2,'23:15')),['home',false,'home'],'enabled:false keeps the times but is off');
});

test('wakeOnMotion uses the same latch: motion page > window > Home while woken',()=>{
  const rules={sleep:{enabled:true,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:true},
    windows:[{page:'evening',start:'22:00',end:'23:00',days:[2]}],motion:{page:'motion',holdS:30,fadeInMs:600,fadeOutMs:1500}};
  const p={signal:'present',eventMs:10000,nowMs:12000,generation:'g1'};
  assert.deepEqual(pick(face(rules),at(2,'22:45'),p),['motion',false,'motion']);
  const noMotion=face({...rules,motion:{...rules.motion,page:null}});
  assert.deepEqual(pick(noMotion,at(2,'22:45'),p),['evening',false,'window']);
  assert.deepEqual(pick(noMotion,at(2,'23:15'),p),['home',false,'wake']);
  const later={...p,nowMs:10000+30000};
  assert.deepEqual(pick(face(rules),at(2,'22:45'),later),['evening',true,'sleep'],'deadline = event + holdS, exclusive');
  assert.deepEqual(pick(face(rules),at(2,'22:45'),{...p,signal:'unknown'}),['evening',true,'sleep'],'unknown never wakes');
});

test('motion latch: one hold per event, never extended by polls; unknown never creates or refreshes',()=>{
  const f=face({motion:{page:'motion',holdS:60,fadeInMs:600,fadeOutMs:1500}});
  let latch=null;const ev=(nowMs,eventMs,signal='present',generation='g1')=>{const r=activePage(f,at(1,'12:00'),{signal,eventMs,nowMs,generation},latch);latch=r.nextLatch;return r.page;};
  assert.equal(ev(1000,1000),'motion');assert.deepEqual(latch,{generation:'g1',eventMs:1000,deadlineMs:61000});
  for(let t=2000;t<61000;t+=15000)assert.equal(ev(t,1000+(t%200)),'motion','the same event re-polled (with jitter) keeps its deadline');
  assert.equal(latch.deadlineMs,61000);
  assert.equal(ev(61000,1100),'home','the deadline passes even though polls kept reporting it');
  assert.equal(latch.deadlineMs,61000,'the expired record stays, so the same event cannot start a second hold');
  assert.equal(ev(70000,null,'unknown'),'home','unknown never creates a latch');
  assert.equal(ev(80000,79000),'motion','a new event latches again');
  assert.equal(ev(90000,null,'unknown'),'motion','an earlier proven event keeps its unexpired deadline through unknown');
  assert.equal(latch.deadlineMs,139000,'unknown did not refresh it');
  assert.equal(ev(100000,99000),'motion');assert.equal(latch.deadlineMs,159000,'a genuinely newer event starts a new hold');
  assert.equal(ev(140000,10000,'absent'),'motion','an older event never shortens or replaces the hold');
  assert.equal(ev(160000,null,'unknown'),'home');
});

test('motion latch resets on a daemon/source generation change; unknown presence never triggers motion',()=>{
  const f=face({motion:{page:'motion',holdS:600,fadeInMs:600,fadeOutMs:1500}});
  const r=activePage(f,at(1,'12:00'),{signal:'present',eventMs:0,nowMs:1000,generation:'g1'},null);
  assert.equal(r.page,'motion');
  const after=activePage(f,at(1,'12:00'),{signal:'unknown',eventMs:null,nowMs:2000,generation:'g2'},r.nextLatch);
  assert.equal(after.page,'home');assert.equal(after.nextLatch,null,'generation change drops it');
  assert.equal(stepLatch(null,{signal:'unknown',eventMs:5,nowMs:6,generation:'g'},60),null);
  assert.equal(stepLatch(null,{signal:'present',eventMs:0,nowMs:60000,generation:'g'},60),null,'already expired event: no latch');
});

test('motion page during a window: motion > window; a motion page equal to Home or unknown is ignored',()=>{
  const f=face({windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]}],motion:{page:'motion',holdS:60,fadeInMs:600,fadeOutMs:1500}});
  const p={signal:'present',eventMs:0,nowMs:1,generation:'g'};
  assert.deepEqual(pick(f,at(1,'09:30'),p),['motion',false,'motion']);
  assert.deepEqual(pick(f,at(1,'09:30')),['morning',false,'window']);
});

test('clock not credible: Home, schedules inactive (why clock), no boundary',()=>{
  const f=face({sleep:{enabled:true,start:'00:00',end:'23:59',days:[0,1,2,3,4,5,6],wakeOnMotion:false},windows:[{page:'morning',start:'00:00',end:'23:59',days:[4]}]});
  const r=activePage(f,{valid:false,day:4,minute:600},none);
  assert.deepEqual([r.page,r.asleep,r.why,r.nextBoundary],['home',false,'clock',null]);
  assert.equal(localClock(0,'UTC').valid,false,'1970 is not credible');
  assert.equal(localClock(CLOCK_FLOOR_MS,'UTC').valid,true);
});

test('schema 1 (and a preview projection with rules disabled) is one page with no rules',()=>{
  assert.deepEqual(pick({schema:1,containers:[]},at(1,'09:30')),['home',false,'home']);
  const one={schema:2,pages:[page('home')],rules:face().rules};
  assert.equal(activePage(one,at(1,'09:30'),none).nextBoundary,null);
});

test('nextBoundary: minutes to the next sleep/window edge, across midnight and the week',()=>{
  const r=face({sleep:{enabled:true,start:'22:30',end:'06:30',days:[5],wakeOnMotion:false},windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]}]}).rules;
  assert.equal(nextBoundary(r,1,minuteOf('08:58')),2);
  assert.equal(nextBoundary(r,1,minuteOf('09:00')),60);
  assert.equal(nextBoundary(r,5,minuteOf('23:00')),minuteOf('06:30')+60,'Friday night sleep ends Saturday 06:30');
  assert.equal(nextBoundary(r,6,minuteOf('06:30')),2*1440+minuteOf('09:00')-minuteOf('06:30'),'next is Monday 09:00');
  assert.equal(nextBoundary(face().rules,1,0),null,'nothing scheduled');
  const always={...r,sleep:{enabled:true,start:'00:00',end:'00:01',days:[0,1,2,3,4,5,6],wakeOnMotion:false},windows:[]};
  assert.equal(nextBoundary(always,3,0),1);
});

test('localClock: the Mirror zone, DST repeated minutes match twice and skipped minutes never occur',()=>{
  const ny='America/New_York';
  // 2026-03-08 02:00 EST jumps to 03:00 EDT: 06:59Z is 01:59, 07:00Z is 03:00.
  assert.deepEqual([localClock(Date.UTC(2026,2,8,6,59),ny).minute,localClock(Date.UTC(2026,2,8,7,0),ny).minute],[119,180]);
  const skipped={start:'02:00',end:'03:00',days:[0]};
  let hits=0;for(let t=Date.UTC(2026,2,8,5,0);t<Date.UTC(2026,2,8,9,0);t+=60000){const c=localClock(t,ny);if(inRange(skipped,c.day,c.minute))hits++;}
  assert.equal(hits,0,'skipped minutes are skipped (no catch-up)');
  // 2026-11-01 01:00-02:00 repeats: 05:30Z (EDT) and 06:30Z (EST) are both 01:30 Sunday.
  const a=localClock(Date.UTC(2026,10,1,5,30),ny),b=localClock(Date.UTC(2026,10,1,6,30),ny);
  assert.deepEqual([a.day,a.minute,b.day,b.minute],[0,90,0,90]);
  hits=0;for(let t=Date.UTC(2026,10,1,4,0);t<Date.UTC(2026,10,1,8,0);t+=60000){const c=localClock(t,ny);if(inRange({start:'01:00',end:'02:00',days:[0]},c.day,c.minute))hits++;}
  assert.equal(hits,120,'repeated minutes match twice');
  // zone change: the same instant in another zone is another local time
  assert.deepEqual([localClock(Date.UTC(2026,11,22,3,0),'UTC').minute,localClock(Date.UTC(2026,11,22,3,0),'Asia/Tokyo').minute],[180,720]);
  assert.equal(localClock(Date.UTC(2026,11,22,3,0),'Asia/Tokyo').day,2,'Tuesday in Tokyo');
});

test('clock jumps: evaluation is stateless in wall time (no catch-up, backward steps re-select)',()=>{
  const f=face({windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]}]});
  assert.equal(activePage(f,at(1,'09:30'),none).page,'morning');
  assert.equal(activePage(f,at(1,'11:30'),none).page,'home','jump forward past the window: no replay');
  assert.equal(activePage(f,at(1,'09:10'),none).page,'morning','jump back into it: shows again');
});
