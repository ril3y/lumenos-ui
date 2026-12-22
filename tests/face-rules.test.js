import test from 'node:test';
import assert from 'node:assert/strict';
import {activePage,inRange,nextBoundary,stepLatch,localClock,minuteOf,CLOCK_FLOOR_MS} from '../apps/face-rules.js';

/* Renderer edge cases beyond the shared vectors (tests/face-rules-vectors.test.js runs those). */
const page=id=>({id,name:id,containers:[]});
function face(rules={}){
  return {schema:2,pages:[page('home'),page('morning'),page('motion'),page('evening')],rules:{
    sleep:{enabled:false,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},windows:[],
    motion:{page:null,holdS:60,fadeInMs:600,fadeOutMs:1500},...rules}};
}
const at=(day,hhmm)=>({day,minute:minuteOf(hhmm),clockValid:true});
const none={state:'unknown',monoS:0,generation:'g1'};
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
  const r={start:'22:30',end:'06:30',days:[6]};
  assert.equal(inRange(r,6,minuteOf('22:30')),true);assert.equal(inRange(r,6,minuteOf('22:29')),false);
  assert.equal(inRange(r,0,minuteOf('00:00')),true,'Sunday morning belongs to Saturday night');
  assert.equal(inRange(r,0,minuteOf('06:29')),true);assert.equal(inRange(r,0,minuteOf('06:30')),false);
  assert.equal(inRange(r,6,minuteOf('03:00')),false,'Saturday early morning belongs to Friday night');
  assert.equal(inRange({start:'23:00',end:'01:00',days:[0]},1,minuteOf('00:30')),true,'Sunday night runs into Monday');
  assert.equal(inRange({start:'00:00',end:'00:00',days:[3]},3,0),false,'start == end never matches');
});

test('midnight: a range ending at 00:00 is overnight and ends exactly at midnight',()=>{
  const f=face({windows:[{page:'evening',start:'20:00',end:'00:00',days:[5]}]});
  assert.deepEqual(pick(f,at(5,'23:59')),['evening',false,'window']);
  assert.deepEqual(pick(f,at(6,'00:00')),['home',false,'home']);
  assert.equal(activePage(f,at(5,'23:59'),none).nextBoundary,1);
});

test('sleep: stable underlying page (window else Home, never motion); wakeOnMotion motion > window > Home',()=>{
  const rules={sleep:{enabled:true,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},
    windows:[{page:'evening',start:'22:00',end:'23:00',days:[2]}],motion:{page:'motion',holdS:30,fadeInMs:600,fadeOutMs:1500}};
  const p={state:'present',monoS:12,generation:'g1',lastMotionAgeS:2};
  assert.deepEqual(pick(face(rules),at(2,'22:45'),p),['evening',true,'sleep']);
  assert.deepEqual(pick(face(rules),at(2,'23:15'),p),['home',true,'sleep']);
  const wake=face({...rules,sleep:{...rules.sleep,wakeOnMotion:true}});
  assert.deepEqual(pick(wake,at(2,'22:45'),p),['motion',false,'motion']);
  const r=activePage(wake,at(2,'22:45'),p);
  assert.deepEqual(pick(wake,at(2,'22:45'),{state:'unknown',monoS:10+30,generation:'g1'},r.nextLatch),['evening',true,'sleep'],'hold over: back to sleep');
});

test('latch over a sequence of polls: one hold per event, jitter never extends, re-poll after expiry may not relatch',()=>{
  const f=face({motion:{page:'motion',holdS:60,fadeInMs:600,fadeOutMs:1500}});
  let latch=null;const ev=(monoS,lastMotionAgeS,state='present',generation='g1')=>{const r=activePage(f,at(1,'12:00'),{state,monoS,generation,lastMotionAgeS},latch);latch=r.nextLatch;return r.page;};
  assert.equal(ev(100,0),'motion');assert.deepEqual(latch,{generation:'g1',eventMonoS:100,deadlineMonoS:160});
  for(let t=102;t<160;t+=2)assert.equal(ev(t,t-100-(t%3)*0.3),'motion');
  assert.equal(latch.deadlineMonoS,160,'polls (with sub-second jitter) never extended it');
  assert.equal(ev(160,60),'home');assert.equal(latch,null);
  assert.equal(ev(161,61),'home','the same event re-polled after its deadline does not relatch');
  assert.equal(ev(170,null,'unknown'),'home');
  assert.equal(ev(180,1),'motion');assert.equal(ev(181,null,'unknown','g2'),'home','generation change drops it');
});

test('clock not credible: Home why clock, no boundary; motion still applies',()=>{
  const f=face({sleep:{enabled:true,start:'00:00',end:'23:59',days:[0,1,2,3,4,5,6],wakeOnMotion:false},motion:{page:'motion',holdS:60,fadeInMs:600,fadeOutMs:1500}});
  assert.deepEqual(pick(f,{day:4,minute:600,clockValid:false}),['home',false,'clock']);
  assert.deepEqual(pick(f,{day:4,minute:600,clockValid:false},{state:'present',monoS:5,generation:'g',lastMotionAgeS:1}),['motion',false,'motion']);
  assert.equal(localClock(0,'UTC').clockValid,false,'1970 is not credible');
  assert.equal(localClock(CLOCK_FLOOR_MS,'UTC').clockValid,true);
});

test('schema 1 (and a preview projection, rules disabled) is one page with no schedule',()=>{
  assert.deepEqual(pick({schema:1,containers:[]},at(1,'09:30')),['home',false,'home']);
  assert.equal(activePage({schema:2,pages:[page('home')],rules:face().rules},at(1,'09:30'),none).nextBoundary,null);
});

test('nextBoundary counts raw edges, including edges hidden by an earlier window, across midnight and the week',()=>{
  const r=face({sleep:{enabled:true,start:'22:30',end:'06:30',days:[5],wakeOnMotion:false},
    windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]},{page:'evening',start:'09:30',end:'11:00',days:[1]}]}).rules;
  assert.equal(nextBoundary(r,1,minuteOf('08:58')),2);
  assert.equal(nextBoundary(r,1,minuteOf('09:00')),30,'evening starts under morning: still an edge');
  assert.equal(nextBoundary(r,5,minuteOf('23:00')),minuteOf('06:30')+60,'Friday night sleep ends Saturday 06:30');
  assert.equal(nextBoundary(r,6,minuteOf('06:30')),2*1440+minuteOf('09:00')-minuteOf('06:30'),'next is Monday 09:00');
  assert.equal(nextBoundary(face().rules,1,0),null,'nothing scheduled');
  const weekly={sleep:{enabled:false},windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]}]};
  assert.equal(nextBoundary(weekly,1,minuteOf('10:00')),7*1440-60,'an edge at this minute counts a week later');
});

test('localClock: the Mirror zone, DST repeated minutes match twice and skipped minutes never occur, zone change',()=>{
  const ny='America/New_York';
  assert.deepEqual([localClock(Date.UTC(2026,2,8,6,59),ny).minute,localClock(Date.UTC(2026,2,8,7,0),ny).minute],[119,180]);
  let hits=0;for(let t=Date.UTC(2026,2,8,5,0);t<Date.UTC(2026,2,8,9,0);t+=60000){const c=localClock(t,ny);if(inRange({start:'02:00',end:'03:00',days:[0]},c.day,c.minute))hits++;}
  assert.equal(hits,0,'skipped minutes are skipped (no catch-up)');
  const a=localClock(Date.UTC(2026,10,1,5,30),ny),b=localClock(Date.UTC(2026,10,1,6,30),ny);
  assert.deepEqual([a.day,a.minute,b.day,b.minute],[0,90,0,90]);
  hits=0;for(let t=Date.UTC(2026,10,1,4,0);t<Date.UTC(2026,10,1,8,0);t+=60000){const c=localClock(t,ny);if(inRange({start:'01:00',end:'02:00',days:[0]},c.day,c.minute))hits++;}
  assert.equal(hits,120,'repeated minutes match twice');
  assert.deepEqual([localClock(Date.UTC(2026,11,22,3,0),'UTC').minute,localClock(Date.UTC(2026,11,22,3,0),'Asia/Tokyo').minute],[180,720]);
  assert.equal(localClock(Date.UTC(2026,11,22,3,0),'Asia/Tokyo').day,2,'Tuesday in Tokyo');
});

test('clock jumps: evaluation is stateless in wall time (no catch-up, backward steps re-select)',()=>{
  const f=face({windows:[{page:'morning',start:'09:00',end:'10:00',days:[1]}]});
  assert.equal(activePage(f,at(1,'09:30'),none).page,'morning');
  assert.equal(activePage(f,at(1,'11:30'),none).page,'home','jump forward past the window: no replay');
  assert.equal(activePage(f,at(1,'09:10'),none).page,'morning','jump back into it: shows again');
});
