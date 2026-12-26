// Clock projection model and ringing ACK (clock contract v1). node --test tests/clock.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseClock,createClockModel,formatRemaining,ringingTitle,ringingHelp} from '../apps/clock-state.js';
import {createClockAck,ACTIVE_MS} from '../apps/clock-overlay.js';

const BOOT='11111111-2222-4333-8444-555555555555',GEN='a'.repeat(32),T1='t_'+'1'.repeat(32),T2='t_'+'2'.repeat(32);
const A1='a_'+'3'.repeat(32),R1='r_'+'4'.repeat(32);
function feed({now=100000,fresh=true,timers=[],ringing=null,next=null,revision=1,generation=GEN,boot=BOOT,settings={}}={}){
  return {schema:1,now_boot_ms:now,health:{fresh,age_ms:fresh?400:9000},
    state:{schema:1,boot_id:boot,generation,revision,observed_boot_ms:now-50,time:{state:'trusted',zone:'America/New_York',last_trusted_utc:'2026-12-26T21:00:00Z'},
      settings:{wakeword_stops:true,tap:'snooze',hold:'stop',...settings},next_alarm:next,timers,ringing}};
}
const running=(deadline,{id=T1,revision=1,label='Pasta'}={})=>({id,label,duration_ms:600000,remaining_ms:600000,deadline_boot_ms:deadline,state:'running',audible:true,revision});

test('parse accepts a full projection and refuses malformed ones', () => {
  assert.equal(parseClock(feed({timers:[running(700000)]})).ok,true);
  assert.deepEqual(parseClock(null),{ok:false,reason:'absent'});
  const bad=[
    f=>{f.schema=2;}, f=>{f.now_boot_ms=1.5;}, f=>{f.now_boot_ms=true;}, f=>{f.health.fresh='yes';},
    f=>{f.state.generation='A'.repeat(32);}, f=>{f.state.boot_id='nope';}, f=>{f.state.time.state='ntp';},
    f=>{f.state.timers=[running(1,{id:'t_x'})];}, f=>{f.state.timers=[running(1),running(2)];},       // duplicate id
    f=>{f.state.timers=[{...running(1),deadline_boot_ms:null}];},                                    // running needs a deadline
    f=>{f.state.timers=[{...running(1),label:'x'.repeat(41)}];}, f=>{f.state.timers=[{...running(1),label:'a‮b'}];},
    f=>{f.state.timers=Array.from({length:17},(_, i)=>running(1,{id:'t_'+String(i).padStart(32,'0')}));},
    f=>{f.state.ringing={ring_id:R1,occurrences:[],started_boot_ms:1,stop_boot_ms:2};},
    f=>{f.state.ringing={ring_id:R1,occurrences:[{kind:'alarm',id:T1}],started_boot_ms:1,stop_boot_ms:2};},  // alarm with a timer id
  ];
  for(const mutate of bad){const f=feed({timers:[running(700000)]});mutate(f);assert.equal(parseClock(f).ok,false,String(mutate));}
});

test('a running timer counts down from the request start and never gets longer', () => {
  const m=createClockModel();
  m.update(feed({now:100000,timers:[running(700000)]}),5000);       // 600 s left, request started at local 5000
  assert.equal(m.view(5000).timers[0].remainingMs,600000);
  assert.equal(m.view(65000).timers[0].remainingMs,540000);
  // A delayed/replayed response (old now_boot_ms) would map later: the retained earlier deadline wins.
  m.update(feed({now:100000,timers:[running(700000)]}),70000);
  assert.equal(m.view(70000).timers[0].remainingMs,535000);
  // A fresh, later sample maps the same or earlier: still the minimum.
  m.update(feed({now:170000,timers:[running(700000)]}),75000);
  assert.equal(m.view(75000).timers[0].remainingMs,530000);
  assert.equal(m.view(10**9).timers[0].remainingMs,0);
});

test('a new timer revision (extend) maps afresh; a new daemon generation resets mappings', () => {
  const m=createClockModel();
  m.update(feed({timers:[running(700000)]}),0);
  m.update(feed({now:100000,timers:[running(760000,{revision:2})]}),0);                    // +60 s extension
  assert.equal(m.view(0).timers[0].remainingMs,660000);
  m.update(feed({now:100000,generation:'b'.repeat(32),timers:[running(160000,{revision:1})]}),1000);
  assert.equal(m.view(1000).timers[0].remainingMs,60000);
});

test('paused, ringing and finished timers', () => {
  const m=createClockModel();
  m.update(feed({timers:[{...running(null,{id:T1}),state:'paused',deadline_boot_ms:null,remaining_ms:42000},
    {...running(null,{id:T2}),state:'stopped',deadline_boot_ms:null,remaining_ms:0}]}),0);
  const v=m.view(999999);
  assert.deepEqual(v.timers.map(t=>[t.id,t.state,t.remainingMs]),[[T1,'paused',42000]]);
});

test('a stale heartbeat or missing clock is unavailable, never a live countdown', () => {
  const m=createClockModel();
  m.update(feed({fresh:false,timers:[running(700000)]}),0);
  assert.equal(m.view(0).health,'unavailable');
  m.update(undefined===undefined?null:null,0);
  assert.equal(m.view(0).health,'absent');
  m.update({junk:true},0);
  assert.equal(m.view(0).health,'unavailable');
});

test('ringing view carries the exact ACK reference', () => {
  const m=createClockModel();
  m.update(feed({revision:7,ringing:{ring_id:R1,occurrences:[{kind:'alarm',id:A1,label:'Gym'}],started_boot_ms:99000,stop_boot_ms:699000}}),0);
  const r=m.view(0).ringing;
  assert.deepEqual([r.boot_id,r.generation,r.ring_id,r.revision],[BOOT,GEN,R1,7]);
  assert.equal(ringingTitle(r),'Gym');
});

test('text helpers', () => {
  assert.equal(formatRemaining(600000),'10:00');
  assert.equal(formatRemaining(59001),'1:00');
  assert.equal(formatRemaining(3723000),'1:02:03');
  assert.equal(formatRemaining(-5),'0:00');
  assert.equal(ringingTitle({occurrences:[{kind:'alarm',label:''},{kind:'alarm',label:''}]}),'2 alarms');
  assert.equal(ringingTitle({occurrences:[{kind:'timer',label:''}]}),"Time's up");
  assert.equal(ringingHelp({tap:'snooze',hold:'stop',wakeword_stops:false}),'Press the button to snooze, hold it to stop.');
  assert.equal(ringingHelp({tap:'none',hold:'none',wakeword_stops:true}),'Say “Hey Lumen” to stop.');
  assert.match(ringingHelp({}),/settings page/);
});

// ---------------------------------------------------------------- ACK reporter
function harness({visible=true}={}){
  const sent=[],frames=[],timers=[];let vis=visible;
  const ack=createClockAck({send:b=>sent.push(b),isVisible:()=>vis,frame:cb=>frames.push(cb),
    setTimer:(fn,ms)=>{const t={fn,ms};timers.push(t);return t;},clearTimer:t=>{const i=timers.indexOf(t);if(i>=0)timers.splice(i,1);}});
  const flushFrames=()=>{while(frames.length)frames.shift()();};
  const fire=ms=>{const t=timers.find(x=>x.ms===ms);assert.ok(t,'timer '+ms);timers.splice(timers.indexOf(t),1);t.fn();};
  return {ack,sent,flushFrames,fire,timers,setVisible:v=>{vis=v;}};
}
const REF={boot_id:BOOT,generation:GEN,ring_id:R1,revision:3};

test('shown:true only after two frames of the exact ring, then a 1 s heartbeat', () => {
  const h=harness();
  h.ack.committed({...REF,shown:true});
  assert.equal(h.sent.length,0);                              // nothing before the paint
  h.flushFrames();
  assert.deepEqual(h.sent.at(-1),{schema:1,...REF,shown:true});
  h.fire(ACTIVE_MS);
  assert.equal(h.sent.length,2);
  assert.equal(h.sent.at(-1).shown,true);
});

test('hidden document, unpainted fallback and stale alerts send shown:false', () => {
  const h=harness({visible:false});
  h.ack.committed({...REF,shown:true});h.flushFrames();
  assert.equal(h.sent.at(-1).shown,false);
  const g=harness();
  g.ack.committed({...REF,shown:true});
  g.fire(300);                                                // no frame ran (hidden tab): fallback, unpainted
  assert.equal(g.sent.at(-1).shown,false);
  const k=harness();
  k.ack.committed({...REF,shown:true});k.flushFrames();
  k.ack.committed({...REF,shown:false});                      // the same ring went off glass: capped at once
  assert.equal(k.sent.at(-1).shown,false);
});

test('nothing ringing sends nothing and stops the heartbeat', () => {
  const h=harness();
  h.ack.committed({...REF,shown:true});h.flushFrames();
  const n=h.sent.length;
  h.ack.committed(null);
  assert.equal(h.timers.length,0);
  assert.equal(h.sent.length,n);
});
