// Clock projection model and ringing ACK (clock contract v1). node --test tests/clock.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseClock,createClockModel,formatRemaining,ringingTitle,ringingHelp} from '../apps/clock-state.js';
import {createClockAck,ACTIVE_MS} from '../apps/clock-overlay.js';

const BOOT='11111111-2222-4333-8444-555555555555',GEN='a'.repeat(32),T1='t_'+'1'.repeat(32),T2='t_'+'2'.repeat(32);
const A1='a_'+'3'.repeat(32),R1='r_'+'4'.repeat(32);
let SEQ=0;
function feed({now=100000,fresh=true,timers=[],ringing=null,next=null,revision=1,generation=GEN,boot=BOOT,settings={},age=null,seq=null,healthRevision=null}={}){
  return {schema:1,now_boot_ms:now,health:{fresh,age_ms:age??(fresh?400:9000),seq:seq??++SEQ,state_revision:healthRevision??revision},
    state:{schema:1,boot_id:boot,generation,revision,observed_boot_ms:now-50,time:{state:'trusted',zone:'America/New_York',last_trusted_utc:'2026-12-26T21:00:00Z'},
      settings:{wakeword_stops:true,button_tap:'snooze',button_hold:'stop',...settings},next_alarm:next,timers,ringing}};
}
const running=(deadline,{id=T1,revision=1,label='Pasta'}={})=>({id,label,duration_ms:600000,remaining_ms:600000,deadline_boot_ms:deadline,state:'running',audible:true,wake_screen:true,revision});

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
  assert.equal(ringingHelp({tap:'none',hold:'none',wakeword_stops:true},{voiceReady:true}),'Say “Hey Lumen” to stop.');
  // owner policy alone is not proof the microphone is listening
  assert.match(ringingHelp({tap:'none',hold:'none',wakeword_stops:true}),/settings page/);
  assert.equal(ringingHelp({tap:'snooze',hold:'stop',wakeword_stops:true},{voiceReady:false}),'Press the button to snooze, hold it to stop.');
  assert.match(ringingHelp({}),/settings page/);
});

// ---------------------------------------------------------------- ACK reporter
function harness({visible=true,isCurrent=()=>true}={}){
  const sent=[],frames=[],timers=[];let vis=visible;
  const ack=createClockAck({send:b=>sent.push(b),isVisible:()=>vis,isCurrent:r=>isCurrent(r),frame:cb=>frames.push(cb),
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

test('when the ring ends: one shown:false for the last exact tuple, then silence', () => {
  const h=harness();
  h.ack.committed({...REF,shown:true});h.flushFrames();
  const n=h.sent.length;
  h.ack.committed(null);
  assert.equal(h.timers.length,0);
  assert.equal(h.sent.length,n+1);
  assert.deepEqual(h.sent.at(-1),{schema:1,...REF,shown:false});
  h.ack.committed(null);                                      // nothing known any more: nothing invented
  assert.equal(h.sent.length,n+1);
  const g=harness();g.ack.committed(null);assert.equal(g.sent.length,0);
});

// ---------------------------------------------------------------- code-lulu review of draft 9688b3d
test('parse: health/timer fields of the pinned projection', () => {
  const ok=feed({timers:[running(700000)]});
  assert.equal(parseClock(ok).ok,true);
  const nullHealth=feed({fresh:false});nullHealth.health={fresh:false,age_ms:null,seq:null,state_revision:null};
  assert.equal(parseClock(nullHealth).ok,true);
  for(const mutate of [f=>{delete f.state.timers[0].revision;},f=>{f.state.timers[0].wake_screen='y';},
      f=>{f.health.seq=1.5;},f=>{f.health.state_revision=true;}]){
    const f=feed({timers:[running(700000)]});mutate(f);assert.equal(parseClock(f).ok,false,String(mutate));
  }
  for(const state of ['waiting_for_time','interrupted']){
    assert.equal(parseClock(feed({timers:[{...running(null),state,deadline_boot_ms:null}]})).ok,true,state);
  }
  const occ=Array.from({length:48},(_,i)=>({kind:'alarm',id:'a_'+String(i).padStart(32,'0')}));
  assert.equal(parseClock(feed({ringing:{ring_id:R1,occurrences:occ,started_boot_ms:1,stop_boot_ms:2}})).ok,true);
  assert.equal(parseClock(feed({ringing:{ring_id:R1,occurrences:[...occ,{kind:'alarm',id:A1}],started_boot_ms:1,stop_boot_ms:2}})).ok,false);
  assert.deepEqual(parseClock(feed({settings:{button_tap:'stop',button_hold:'none'}})).clock.settings,{wakeword_stops:true,tap:'stop',hold:'none'});
});

test('a same-revision body change cannot renew a timer', () => {
  const m=createClockModel();
  m.update(feed({timers:[running(700000,{revision:4})]}),0);
  m.update(feed({timers:[running(900000,{revision:4})]}),0);          // later deadline, same resource revision
  assert.equal(m.view(0).timers[0].remainingMs,600000);
});

test('state never goes backwards: lower revision or a replaced generation is ignored', () => {
  const m=createClockModel();
  m.update(feed({revision:5,timers:[running(700000,{revision:2})]}),0);
  m.update(feed({revision:4,timers:[]}),0);                            // older state arriving late
  assert.equal(m.view(0).timers.length,1);
  const B='b'.repeat(32);
  m.update(feed({generation:B,revision:1,timers:[]}),0);               // daemon restarted
  assert.equal(m.view(0).timers.length,0);
  m.update(feed({generation:GEN,revision:9,timers:[running(700000)]}),0);   // the dead daemon's state, delayed
  assert.equal(m.view(0).timers.length,0);
  m.update(feed({boot:'99999999-2222-4333-8444-555555555555',generation:GEN,revision:1,timers:[running(700000)]}),0);  // new boot
  assert.equal(m.view(0).timers.length,1);
});

test('health expires locally from the request start and a replayed heartbeat never refreshes it', () => {
  const m=createClockModel();
  m.update(feed({age:1000,seq:10}),2000);                              // local deadline 2000+4000
  assert.equal(m.view(5999).health,'ok');
  assert.equal(m.view(6000).health,'unavailable');
  m.update(feed({age:1000,seq:10}),5000);                              // same heartbeat replayed later
  assert.equal(m.view(6500).health,'unavailable');
  m.update(feed({age:0,seq:9}),6000);                                  // an older heartbeat
  assert.equal(m.view(6500).health,'unavailable');
  m.update(feed({age:200,seq:11}),7000);                               // a genuinely new one
  assert.equal(m.view(7000).health,'ok');
  m.update(feed({age:200,seq:12,revision:3,healthRevision:2}),7500);   // heartbeat for another state revision
  assert.equal(m.view(7500).health,'unavailable');
  m.update(feed({age:7000,seq:13}),8000);                              // delayed past its deadline: stale on arrival
  assert.equal(m.view(8000).health,'unavailable');
});

// ---------------------------------------------------------------- code-lulu re-review of 8c753b5
test('an outage between a new and an old reply never re-admits the old state or lends it health', () => {
  for(const gap of [m=>m.unavailable(),m=>m.update(null,500),m=>m.update({junk:1},500)]){
    const m=createClockModel(),A='r_'+'a'.repeat(32),B='r_'+'b'.repeat(32);
    const ring=id=>({ring_id:id,occurrences:[{kind:'alarm',id:A1}],started_boot_ms:1,stop_boot_ms:10**9});
    m.update(feed({revision:10,seq:10,age:0,ringing:ring(A)}),0);
    gap(m);
    m.update(feed({revision:9,seq:9,age:0,ringing:ring(B)}),1000);
    const v=m.view(1000);
    assert.notEqual(v.ringing?.ring_id,B,String(gap));
    assert.notEqual(v.health,'ok',String(gap));
    assert.equal(m.current({boot_id:BOOT,generation:GEN,ring_id:B,revision:9},1000),false);
  }
  // a replaced generation stays retired across a gap
  const m=createClockModel();
  m.update(feed({generation:GEN,revision:3}),0);
  m.update(feed({generation:'b'.repeat(32),revision:1}),0);
  m.unavailable();
  m.update(feed({generation:GEN,revision:50,ringing:{ring_id:R1,occurrences:[{kind:'alarm',id:A1}],started_boot_ms:1,stop_boot_ms:2}}),0);
  assert.equal(m.view(0).ringing,null);
});

test('a heartbeat for an older seq after a newer one is never fresh', () => {
  const m=createClockModel();
  m.update(feed({seq:20,age:0}),0);
  m.update(feed({seq:19,age:0}),1000);
  assert.equal(m.view(1000).health,'unavailable');
});

test('paint delayed past health expiry, and heartbeats after it, send shown:false', () => {
  const m=createClockModel();let now=0;
  const ref={boot_id:BOOT,generation:GEN,ring_id:R1,revision:7};
  m.update(feed({revision:7,age:0,ringing:{ring_id:R1,occurrences:[{kind:'alarm',id:A1}],started_boot_ms:1,stop_boot_ms:10**9}}),0);
  const h=harness({isCurrent:r=>m.current(r,now)});
  h.ack.committed({...ref,shown:true});
  now=6000;h.flushFrames();                                   // both frames arrive after the 5 s heartbeat lapsed
  assert.equal(h.sent.at(-1).shown,false);
  const g=harness({isCurrent:r=>m.current(r,now)});now=0;
  g.ack.committed({...ref,shown:true});g.flushFrames();
  assert.equal(g.sent.at(-1).shown,true);
  now=6000;g.fire(ACTIVE_MS);                                 // no new fetch or render: the heartbeat itself rechecks
  assert.equal(g.sent.at(-1).shown,false);
});

test('waiting_for_time / interrupted timers may have no remaining time', () => {
  const held=state=>({...running(null),state,deadline_boot_ms:null,remaining_ms:null});
  assert.equal(parseClock(feed({timers:[held('waiting_for_time')]})).ok,true);
  assert.equal(parseClock(feed({timers:[held('interrupted')]})).ok,true);
  assert.equal(parseClock(feed({timers:[{...held('paused')}]})).ok,false);
  const m=createClockModel();m.update(feed({timers:[held('interrupted')]}),0);
  assert.deepEqual(m.view(0).timers.map(t=>[t.state,t.remainingMs]),[['interrupted',null]]);
});

// ---------------------------------------------------------------- canonical fixture (core publisher-generated)
test('canonical clock projection fixture: exact bytes, every valid accepted, every invalid refused', async () => {
  const {readFileSync}=await import('node:fs');const {createHash}=await import('node:crypto');
  const bytes=readFileSync(new URL('./fixtures/clock-projection.json',import.meta.url));
  // Pinned in mirror-notes/contracts/clock-v1.md; copied from the core repo, never regenerated here.
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'b178b08acec9c441ebb8a8609010f29f54747f3c26d88047c226275e2d68fe07');
  const fx=JSON.parse(bytes);
  assert.equal(fx.valid.length,14);assert.equal(fx.invalid.length,14);
  for(const v of fx.valid)assert.equal(parseClock(v.feed).ok,true,v.id);
  for(const v of fx.invalid)assert.equal(parseClock(v.feed).ok,false,v.id);
});

test('a newer state with the same seq but fresh:false or an old health revision is unhealthy at once (code-lulu b70533f)', async () => {
  const fs=await import('node:fs');const {createClockModel}=await import('../apps/clock-state.js');
  const vectors=JSON.parse(fs.readFileSync(new URL('./fixtures/clock-projection.json',import.meta.url)));
  for(const variant of ['unfresh','old-health-revision']){
    const old=structuredClone(vectors.valid.find(v=>v.id==='idle').feed);
    const next=structuredClone(vectors.valid.find(v=>v.id==='alarm-and-timer-ringing').feed);
    next.now_boot_ms=old.now_boot_ms+100;next.state.revision=old.state.revision+1;next.state.observed_boot_ms=next.now_boot_ms;
    next.state.ringing.started_boot_ms=next.now_boot_ms;next.state.ringing.stop_boot_ms=next.now_boot_ms+600000;
    next.health={...old.health,age_ms:old.health.age_ms+100,...(variant==='unfresh'?{fresh:false}:{})};
    const model=createClockModel();model.update(old,0);model.update(next,100);
    const view=model.view(100);
    assert.notEqual(view.health,'ok',variant);assert.equal(model.current(view.ringing,100),false,variant);
  }
});
