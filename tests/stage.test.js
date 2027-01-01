/* Stage layer (apps/stage.js), its card rule (apps/stage-card.js) and the feed's `stage` parsing, with a fake video
 * element, fake frames and a fake clock. No browser, no media. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createStage,appPlaying,stripText,CLIP_URL,POSTER_URL,LOAD_MS,TAIL_MS,STALL_MS,POLL_MS,STATUS_GRACE_MS,READY_CAP_MS} from '../apps/stage.js';
import {createStageCards,appName} from '../apps/stage-card.js';
import {createCardGate} from '../apps/card-gate.js';
import {createAckReporter} from '../apps/voice-ack.js';
import {parseStage} from '../apps/display-bridge.js';
import {fetchMediaStatus,MEDIA_STATUS_URL} from '../apps/stage-status.js';

const RUN='app-'+'1'.repeat(32),PLAYING={state:'playing',request_id:RUN},IDLE={state:'idle',request_id:null};
class Node{
  constructor(tag,log){this.tag=tag;this.log=log;this.attrs={};this.handlers={};this.children=[];this.parent=null;Object.defineProperty(this,'parentNode',{get:()=>this.parent});this.hidden=false;this.className='';
    this.style={values:{},setProperty:(k,v)=>{this.style.values[k]=v;},removeProperty:(k)=>{delete this.style.values[k];}};
    this.videoWidth=1080;this.naturalWidth=540;this.ended=false;this.plays=0;this.playResult=()=>Promise.resolve();}
  addEventListener(name,fn){(this.handlers[name]??=[]).push(fn);}
  fire(name){for(const fn of this.handlers[name]||[])fn({type:name});}
  setAttribute(k,v){this.attrs[k]=String(v);}
  removeAttribute(k){delete this.attrs[k];if(k==='src'){this._src=undefined;this.log.push(this.tag+':src-removed');}}
  getAttribute(k){return k in this.attrs?this.attrs[k]:null;}
  hasAttribute(k){return k in this.attrs;}
  set src(v){this._src=v;this.log.push(this.tag+':src='+v);}
  get src(){return this._src;}
  replaceChildren(...nodes){for(const c of this.children)c.parent=null;this.children=nodes;for(const c of nodes)c.parent=this;}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(c=>c!==this);this.parent=null;}this.log.push(this.tag+':removed');}
  pause(){this.log.push('video:pause');}
  load(){this.log.push('video:load');}
  play(){this.plays++;return this.playResult();}
}
function rig({status=IDLE}={}){
  const log=[],made=[],doc={createElement:(tag)=>{const n=new Node(tag,log);made.push(n);return n;}};
  const host=new Node('host',log);host.ownerDocument=doc;host.hidden=true;
  let clock=0,seq=0;const timers=new Map(),frames=[];
  const events=[],r={log,made,host,status,events,statusCalls:0,
    setTimer:(fn,ms)=>{timers.set(++seq,{fn,at:clock+ms});return seq;},clearTimer:(id)=>{timers.delete(id);},
    frame:(fn)=>{frames.push(fn);},
    paint(){const batch=frames.splice(0);for(const fn of batch)fn();},
    // Advance the fake clock, firing due timers in order and letting promise callbacks settle after each.
    async advance(ms){
      const until=clock+ms;
      for(;;){
        const due=[...timers].filter(([,t])=>t.at<=until).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
        if(!due)break;timers.delete(due[0]);clock=Math.max(clock,due[1].at);due[1].fn();await settle();
      }
      clock=until;await settle();
    },
    find:(tag)=>made.filter(n=>n.tag===tag).at(-1),
  };
  r.stage=createStage({host,fetchStatus:async()=>{r.statusCalls++;if(r.status instanceof Error)throw r.status;return r.status;},
    onReady:(key)=>events.push(['ready',key]),onFail:(key,reason)=>events.push(['fail',key,reason]),onDone:(key,reason)=>events.push(['done',key,reason]),
    frame:r.frame,setTimer:r.setTimer,clearTimer:r.clearTimer,now:()=>clock});
  return r;
}
const settle=async()=>{for(let i=0;i<8;i++)await null;};
const SHOW={key:'k1',seconds:6,name:'Boo'};
async function toReady(r){
  assert.equal(r.stage.show(SHOW),true);const video=r.find('video');
  video.fire('loadeddata');r.paint();r.paint();await settle();
  assert.equal(r.stage.state(),'ready');return video;
}
async function toPlaying(r){const video=await toReady(r);r.status=PLAYING;await r.advance(POLL_MS);assert.equal(r.stage.state(),'playing');return video;}
const gone=(r)=>{assert.equal(r.host.hidden,true);assert.equal(r.host.children.length,0);assert.equal(r.stage.key(),null);assert.equal(r.stage.state(),'done');
  assert.ok(!('data-mode' in r.host.attrs)&&!('data-run' in r.host.attrs));};

test('stage: ready only after loadeddata and two painted frames; hidden until there is a picture',async()=>{
  const r=rig();assert.equal(r.stage.state(),'idle');
  assert.equal(r.stage.show(SHOW),true);assert.equal(r.stage.state(),'loading');
  const video=r.find('video');
  assert.equal(video.src,CLIP_URL);assert.equal(video.muted,true);assert.equal(video.playsInline,true);assert.equal(video.preload,'auto');
  assert.ok(video.hasAttribute('muted')&&video.hasAttribute('playsinline'));
  assert.equal(r.host.hidden,true,'the text card stays in view while the clip loads');
  r.paint();r.paint();await r.advance(LOAD_MS-1);assert.deepEqual(r.events,[],'frames alone are not a picture');
  video.fire('loadeddata');assert.equal(r.host.hidden,false);assert.equal(r.host.attrs['data-mode'],'video');
  assert.deepEqual(r.events,[],'not at loadeddata');
  r.paint();assert.deepEqual(r.events,[],'not after one frame');
  r.paint();await settle();assert.deepEqual(r.events,[["ready","k1"]]);assert.equal(r.stage.state(),'ready');
  assert.equal(video.plays,0,'paused on the first frame');
  const strip=r.host.children.at(-1);assert.equal(strip.className,'stage-strip');assert.equal(strip.textContent,'Boo · Stop from the Apps page');
  assert.equal(r.host.style.values['--stage-seconds'],'6s');
  await r.advance(LOAD_MS);assert.equal(r.stage.state(),'ready','the load timeout was cancelled');assert.equal(r.find('img'),undefined);
});

test('stage: plays only when the status reports an app run playing; never on its own',async()=>{
  const r=rig();const video=await toReady(r);
  await r.advance(500);assert.equal(video.plays,0);assert.ok(r.statusCalls>=4,'polls every 100 ms');
  r.status={state:'playing',request_id:'agent-1'};await r.advance(300);assert.equal(video.plays,0,'not an app run');
  r.status={state:'stopping',request_id:RUN};await r.advance(300);assert.equal(video.plays,0);
  r.status=PLAYING;await r.advance(POLL_MS);assert.equal(video.plays,1);assert.equal(r.stage.state(),'playing');
  await r.advance(1000);assert.equal(video.plays,1,'play() once');
});

test('stage: poster fallback on video error, with the receipt only after the poster is painted',async()=>{
  const r=rig();r.stage.show(SHOW);const video=r.find('video');
  video.fire('error');
  assert.deepEqual(r.log.filter(x=>x.startsWith('video:')),['video:src='+CLIP_URL,'video:pause','video:src-removed','video:load','video:removed']);
  const image=r.find('img');assert.equal(image.src,POSTER_URL);assert.equal(r.stage.mode(),'poster');assert.equal(r.host.hidden,true);
  r.paint();r.paint();assert.deepEqual(r.events,[]);
  image.fire('load');assert.equal(r.host.hidden,false);assert.equal(r.host.attrs['data-mode'],'poster');assert.deepEqual(r.events,[]);
  r.paint();assert.deepEqual(r.events,[]);r.paint();await settle();assert.deepEqual(r.events,[["ready","k1"]]);
  assert.deepEqual(r.host.children.map(c=>c.className),['stage-poster','stage-flash','stage-strip']);
  assert.ok(!('data-run' in r.host.attrs),'the animation waits for the sound');
  r.status=PLAYING;await r.advance(POLL_MS);assert.equal(r.stage.state(),'playing');assert.ok('data-run' in r.host.attrs);
  r.status=IDLE;await r.advance(POLL_MS);gone(r);assert.ok(r.log.includes('img:src-removed')&&r.log.includes('img:removed'));
  assert.deepEqual(r.events.at(-1),['done','k1','status']);assert.ok(!r.events.some(e=>e[0]==='fail'));
});

test('stage: poster fallback when no first frame arrives in 1.5 s, or the clip has no picture',async()=>{
  const r=rig();r.stage.show(SHOW);const video=r.find('video');
  await r.advance(LOAD_MS-1);assert.equal(r.find('img'),undefined);
  await r.advance(1);assert.equal(r.find('img').src,POSTER_URL);assert.equal(video.parent,null);
  video.fire('loadeddata');r.paint();r.paint();assert.deepEqual(r.events,[],'a late first frame of the dropped clip is ignored');
  r.find('img').fire('load');r.paint();r.paint();await settle();assert.deepEqual(r.events,[["ready","k1"]]);
  const s=rig();s.stage.show(SHOW);const audioOnly=s.find('video');audioOnly.videoWidth=0;audioOnly.fire('loadeddata');
  assert.equal(s.host.hidden,true);assert.equal(s.stage.mode(),'poster');assert.equal(s.find('img').src,POSTER_URL);
});

test('stage: an error between the first frame and its paint still falls back, and the layer hides again',async()=>{
  const r=rig();r.stage.show(SHOW);const video=r.find('video');
  video.fire('loadeddata');assert.equal(r.host.hidden,false);video.fire('error');
  assert.equal(r.host.hidden,true);r.paint();r.paint();assert.deepEqual(r.events,[]);
  r.find('img').fire('load');r.paint();r.paint();await settle();assert.deepEqual(r.events,[["ready","k1"]]);
});

test('stage: a rejected play() falls back to the poster; the frame stays until the poster is in',async()=>{
  const r=rig();const video=await toReady(r);video.playResult=()=>Promise.reject(new Error('NotAllowedError'));
  r.status=PLAYING;await r.advance(POLL_MS);
  assert.equal(video.plays,1);assert.equal(r.stage.mode(),'poster');assert.equal(video.parent,r.host,'last frame still shown');
  const image=r.find('img');image.fire('load');
  assert.equal(video.parent,null);assert.equal(r.host.children[0],image);assert.ok('data-run' in r.host.attrs,'already playing: animate at once');
  r.paint();r.paint();await settle();assert.deepEqual(r.events,[["ready","k1"]],'ready is reported once');
  const s=rig();const v2=await toReady(s);v2.play=()=>{throw new Error('sync');};
  s.status=PLAYING;await s.advance(POLL_MS);assert.equal(s.stage.mode(),'poster');
  await s.advance(LOAD_MS);gone(s);assert.deepEqual(s.events.slice(1),[['fail','k1','poster-timeout'],['done','k1','poster-timeout']],'no poster either: receipt withdrawn');
});

test('stage: onFail and no ready when the clip and the poster both fail',async()=>{
  const r=rig();r.stage.show(SHOW);r.find('video').fire('error');r.find('img').fire('error');
  gone(r);assert.deepEqual(r.events,[['fail','k1','poster-error'],['done','k1','poster-error']]);
  const s=rig();s.stage.show(SHOW);await s.advance(LOAD_MS);assert.deepEqual(s.events,[]);
  await s.advance(LOAD_MS-1);assert.deepEqual(s.events,[]);await s.advance(1);
  gone(s);assert.deepEqual(s.events,[['fail','k1','poster-timeout'],['done','k1','poster-timeout']]);
  s.find('img').fire('load');s.paint();s.paint();assert.equal(s.events.length,2,'a late poster does nothing');
  const t=rig();t.stage.show(SHOW);t.find('video').fire('error');const broken=t.find('img');broken.naturalWidth=0;broken.fire('load');
  gone(t);assert.deepEqual(t.events[0],['fail','k1','poster-invalid']);
  assert.equal(t.statusCalls+s.statusCalls+r.statusCalls,0,'a run that never showed anything never polls');
});

test('stage: teardown when the feed clears it, removing the elements and dropping the source',async()=>{
  for(const phase of ['loading','ready','playing']){
    const r=rig();let video;
    if(phase==='loading'){r.stage.show(SHOW);video=r.find('video');}else video=await(phase==='ready'?toReady:toPlaying)(r);
    r.log.length=0;r.stage.clear('feed');gone(r);
    assert.deepEqual(r.log,['video:pause','video:src-removed','video:load','video:removed'],phase);
    assert.deepEqual(r.events.at(-1),['done','k1','feed']);assert.ok(!r.events.some(e=>e[0]==='fail'));
    const calls=r.statusCalls;video.fire('loadeddata');video.fire('error');video.fire('stalled');r.paint();r.paint();await r.advance(30000);
    assert.equal(r.statusCalls,calls,'no poll after teardown');assert.equal(r.events.filter(e=>e[0]==='done').length,1);gone(r);
  }
});

test('stage: teardown when the status leaves playing after having been playing',async()=>{
  const r=rig();await toPlaying(r);
  r.status=IDLE;await r.advance(POLL_MS);gone(r);assert.deepEqual(r.events.at(-1),['done','k1','status']);
  const s=rig();await toReady(s);s.status=IDLE;await s.advance(2000);assert.equal(s.stage.state(),'ready','idle before the sound starts is not an end');
  const t=rig();await toPlaying(t);t.status=new Error('down');
  await t.advance(STATUS_GRACE_MS-POLL_MS);assert.equal(t.stage.state(),'playing','a short status gap is tolerated');
  await t.advance(2*POLL_MS);gone(t);assert.deepEqual(t.events.at(-1),['done','k1','status-lost']);
  const u=rig();await toPlaying(u);u.status=null;await u.advance(300);u.status=PLAYING;await u.advance(STATUS_GRACE_MS+500);
  assert.equal(u.stage.state(),'playing','the gap is counted from the last answer');
});

test('stage: its own timer ends the run seconds + 1.5 s after ready, whatever the OS says',async()=>{
  const r=rig();await toPlaying(r);
  await r.advance(6000+TAIL_MS-POLL_MS-1);assert.equal(r.stage.state(),'playing');
  await r.advance(1);gone(r);assert.deepEqual(r.events.at(-1),['done','k1','timer']);
  const s=rig();await toReady(s);await s.advance(6000+TAIL_MS);gone(s);assert.deepEqual(s.events.at(-1),['done','k1','timer']);
});

test('stage: stalled for over 1 s while playing, or a video error once shown, fails and tears down',async()=>{
  const r=rig();const video=await toPlaying(r);
  video.fire('stalled');await r.advance(STALL_MS-1);assert.equal(r.stage.state(),'playing');
  video.fire('timeupdate');await r.advance(STALL_MS);assert.equal(r.stage.state(),'playing','frames moved again: disarmed');
  video.fire('waiting');video.fire('stalled');await r.advance(STALL_MS-1);assert.equal(r.stage.state(),'playing');
  await r.advance(1);gone(r);assert.deepEqual(r.events.slice(-2),[['fail','k1','stalled'],['done','k1','stalled']]);
  const s=rig();const v2=await toPlaying(s);v2.fire('error');gone(s);assert.deepEqual(s.events.slice(-2),[['fail','k1','video-error'],['done','k1','video-error']]);
  const t=rig();const v3=await toReady(t);v3.fire('stalled');await t.advance(STALL_MS*2);assert.equal(t.stage.state(),'ready','paused first frame: stalled is not a failure');
  v3.fire('error');gone(t);assert.deepEqual(t.events.at(-2),['fail','k1','video-error']);
  const u=rig();const v4=await toPlaying(u);v4.ended=true;v4.fire('stalled');await u.advance(STALL_MS*2);assert.equal(u.stage.state(),'playing','ended holds its last frame');
});

test('stage: no second run while one is live, no replay of a used key, fresh elements for a new key',async()=>{
  const r=rig();await toReady(r);
  assert.equal(r.stage.show({key:'k2',seconds:6,name:'Boo'}),false);assert.equal(r.stage.show(SHOW),false);
  assert.equal(r.made.filter(n=>n.tag==='video').length,1);assert.equal(r.stage.key(),'k1');
  r.stage.clear();assert.equal(r.stage.show(SHOW),false,'the same run is never shown twice');assert.equal(r.host.hidden,true);
  assert.equal(r.stage.show({key:'k2',seconds:6,name:'Boo'}),true);
  const videos=r.made.filter(n=>n.tag==='video');assert.equal(videos.length,2);assert.notEqual(videos[0],videos[1]);assert.equal(videos[1].src,CLIP_URL);
  for(const bad of [null,{},{key:'',seconds:6},{key:'k3'},{key:'k3',seconds:0},{key:'k3',seconds:15.5},{key:'k3',seconds:'6'},{key:3,seconds:6}]){
    const s=rig();assert.equal(s.stage.show(bad),false,JSON.stringify(bad));assert.equal(s.made.length,0);}
});

test('stage: an earlier app run still playing at ready is foreign: it neither starts nor ends this run',async()=>{
  const OLD={state:'playing',request_id:'app-'+'0'.repeat(32)};
  const r=rig({status:OLD});const video=await toReady(r);
  await r.advance(1000);assert.equal(video.plays,0,'the earlier run playing is not this run starting');assert.equal(r.stage.state(),'ready');
  r.status=IDLE;await r.advance(500);assert.equal(r.stage.state(),'ready','the earlier run stopping does not end this one');assert.equal(video.plays,0);
  r.status=PLAYING;await r.advance(POLL_MS);assert.equal(video.plays,1);assert.equal(r.stage.state(),'playing');
  r.status=IDLE;await r.advance(POLL_MS);gone(r);assert.deepEqual(r.events.at(-1),['done','k1','status']);
  // The earlier run hands straight over to this one, with no idle poll between.
  const s=rig({status:OLD});const v2=await toReady(s);s.status=PLAYING;await s.advance(POLL_MS);assert.equal(v2.plays,1);
  s.status=OLD;await s.advance(POLL_MS);gone(s);assert.deepEqual(s.events.at(-1),['done','k1','status'],'another id playing means this run left playing');
  // Own run replaced by a different app run while playing: also an end.
  const t=rig();await toPlaying(t);t.status={state:'playing',request_id:'app-'+'9'.repeat(32)};await t.advance(POLL_MS);gone(t);
});

test('stage: no receipt until the status has answered once; a run not ready inside the cap fails',async()=>{
  const r=rig({status:new Error('down')});r.stage.show(SHOW);const video=r.find('video');
  video.fire('loadeddata');r.paint();r.paint();await settle();
  assert.equal(r.host.hidden,false);assert.deepEqual(r.events,[],'painted, but an earlier run cannot be ruled out yet');
  await r.advance(500);assert.deepEqual(r.events,[]);assert.ok(r.statusCalls>=4,'asks again');
  r.status=IDLE;await r.advance(POLL_MS);assert.deepEqual(r.events,[['ready','k1']]);
  await r.advance(READY_CAP_MS);assert.equal(r.stage.state(),'ready','the cap is off once ready');
  const s=rig({status:null});s.stage.show(SHOW);s.find('video').fire('loadeddata');s.paint();s.paint();
  await s.advance(READY_CAP_MS-1);assert.equal(s.stage.state(),'loading');assert.equal(s.host.hidden,false);
  await s.advance(1);gone(s);assert.deepEqual(s.events,[['fail','k1','ready-timeout'],['done','k1','ready-timeout']]);
  // Revealed, but the two frames never come (a page that stopped painting): the cap still takes the layer down.
  const t=rig();t.stage.show(SHOW);t.find('video').fire('loadeddata');assert.equal(t.host.hidden,false);
  await t.advance(READY_CAP_MS-1);assert.equal(t.stage.state(),'loading');await t.advance(1);
  gone(t);assert.deepEqual(t.events,[['fail','k1','ready-timeout'],['done','k1','ready-timeout']]);assert.equal(t.statusCalls,0);
  assert.equal(READY_CAP_MS,LOAD_MS*2+1000);
});

test('stage: a video error while the pre-ready status read is out gives no receipt until the poster is painted',async()=>{
  for(const answer of ['pending','unknown']){
    const r=rig({status:answer==='unknown'?null:IDLE});let release=null;
    const host=r.host;
    const stage=answer==='unknown'?r.stage:createStage({host,fetchStatus:()=>new Promise(done=>{release=()=>done(IDLE);}),
      onReady:(key)=>r.events.push(['ready',key]),onFail:(key,reason)=>r.events.push(['fail',key,reason]),onDone:(key,reason)=>r.events.push(['done',key,reason]),
      frame:r.frame,setTimer:r.setTimer,clearTimer:r.clearTimer,now:()=>0});
    stage.show(SHOW);const video=r.find('video');video.fire('loadeddata');r.paint();r.paint();await settle();
    if(answer==='unknown')await r.advance(250);
    assert.deepEqual(r.events,[],answer);video.fire('error');assert.equal(host.hidden,true);
    if(answer==='pending'){release();await settle();}else{r.status=IDLE;await r.advance(300);}
    assert.deepEqual(r.events,[],answer+': the status answered, but nothing is on glass');assert.equal(stage.state(),'loading');
    const image=r.find('img');image.fire('load');assert.equal(host.hidden,false);r.paint();r.paint();
    if(answer==='pending'){await settle();release();}
    await settle();await r.advance(answer==='unknown'?POLL_MS:0);
    assert.deepEqual(r.events,[['ready','k1']],answer+': ready once, with the poster up');assert.equal(host.hidden,false);assert.equal(stage.mode(),'poster');
  }
  // The same, with the poster failing: onFail, never ready.
  const r=rig({status:null});r.stage.show(SHOW);const video=r.find('video');video.fire('loadeddata');r.paint();r.paint();await r.advance(250);
  video.fire('error');r.status=IDLE;await r.advance(300);assert.deepEqual(r.events,[]);
  r.find('img').fire('error');gone(r);await r.advance(5000);r.paint();r.paint();await settle();
  assert.deepEqual(r.events,[['fail','k1','poster-error'],['done','k1','poster-error']]);
  const s=rig({status:null});s.stage.show(SHOW);const v2=s.find('video');v2.fire('loadeddata');s.paint();s.paint();await s.advance(250);
  v2.fire('error');s.status=IDLE;await s.advance(LOAD_MS);gone(s);
  assert.deepEqual(s.events,[['fail','k1','poster-timeout'],['done','k1','poster-timeout']]);
});

test('stage: status judgement and strip text',()=>{
  assert.equal(appPlaying(PLAYING),RUN);
  for(const v of [IDLE,{state:'playing',request_id:null},{state:'playing',request_id:'app-short'},{state:'playing',request_id:'q_'+'1'.repeat(32)},{state:'stopping',request_id:RUN}])assert.equal(appPlaying(v),false,JSON.stringify(v));
  for(const v of [null,undefined,'playing',[],{},{state:1}])assert.equal(appPlaying(v),null,JSON.stringify(v));
  assert.equal(stripText('Boo'),'Boo · Stop from the Apps page');assert.equal(stripText(''),'Stop from the Apps page');assert.equal(stripText(null),'Stop from the Apps page');
  assert.equal(appName({source:'Boo app',title:'Boo is playing'}),'Boo');assert.equal(appName({title:'Night Owl is playing'}),'Night Owl');
  assert.equal(appName({source:'Family scares'}),'Family scares');assert.equal(appName(undefined),'');assert.equal(appName({source:' app'}),'app');
});

test('feed stage parsing: malformed values are null, an absent key is inert',()=>{
  const good={publisher:'app_boo',id:'playing',revision:3,seconds:6};
  assert.deepEqual(parseStage(good),good);assert.deepEqual(parseStage({...good,seconds:15,extra:'ignored'}),{...good,seconds:15});
  assert.deepEqual(parseStage({...good,seconds:0.5}),{...good,seconds:0.5});
  for(const bad of [undefined,null,false,0,'app_boo',[],[good],{},{...good,publisher:'agent'},{...good,publisher:'app_'},{...good,publisher:'app_b/../x'},
    {...good,publisher:'app_'+'a'.repeat(61)},{...good,publisher:7},{...good,id:''},{...good,id:'play ing'},{...good,id:'a'.repeat(65)},{...good,id:null},
    {...good,revision:0},{...good,revision:-1},{...good,revision:1.5},{...good,revision:'3'},{...good,revision:2**53},
    {...good,seconds:0},{...good,seconds:-1},{...good,seconds:15.01},{...good,seconds:'6'},{...good,seconds:NaN},{...good,seconds:Infinity},{...good,seconds:null}])
    assert.equal(parseStage(bad),null,JSON.stringify(bad));
});

const CARD={publisher:'app_boo',id:'playing',revision:3,generation:'a'.repeat(32)},WANT={publisher:'app_boo',id:'playing',revision:3,seconds:6},STAGED={...CARD,stage:true};
function cards(){
  const got=[],calls=[];let live=null,cards=null;const used=new Set();
  const stage={key:()=>live,show:(v)=>{calls.push(['show',v]);if(live||used.has(v.key))return false;used.add(v.key);live=v.key;return true;},
    clear:(reason)=>{calls.push(['clear',reason]);const key=live;if(!key)return;live=null;cards.done(key);}};
  const gate=createCardGate({reporter:{card:v=>got.push(v)},isProtected:()=>false});
  cards=createStageCards({stage,gate,nameOf:()=>'Boo'});
  return {got,calls,stage,cards,end(){const key=live;live=null;cards.done(key);},key:()=>live};
}
test('stage card: no receipt before the layer is ready; withdrawn on any teardown; never as a plain card',()=>{
  const c=cards();
  c.cards.feed(WANT);assert.deepEqual(c.calls,[],'no card on glass yet: nothing starts');
  c.cards.card(CARD);
  assert.deepEqual(c.calls,[['show',{key:JSON.stringify(['a'.repeat(32),'app_boo','playing',3]),seconds:6,name:'Boo'}]]);
  assert.equal(c.got.at(-1),null,'placed text card alone is not confirmed');assert.ok(c.got.every(v=>v===null));
  c.cards.ready(c.key());assert.deepEqual(c.got.at(-1),STAGED);
  c.end();assert.equal(c.got.at(-1),null,'layer gone: receipt withdrawn');
  c.cards.feed(WANT);c.cards.card({...CARD});assert.equal(c.got.at(-1),null,'same run is not restarted or confirmed');
  c.cards.feed(null);assert.equal(c.got.at(-1),null,'stage cleared with the card still placed: still no plain receipt');
  c.cards.card(null);assert.equal(c.got.at(-1),null);
});
test('stage card: feed loss tears down; a new revision or a new control generation is a new run',()=>{
  const c=cards();c.cards.feed(WANT);c.cards.card(CARD);c.cards.ready(c.key());assert.deepEqual(c.got.at(-1),STAGED);
  c.cards.feed(null);assert.deepEqual(c.calls.at(-1),['clear','feed']);assert.equal(c.key(),null);assert.equal(c.got.at(-1),null);
  const next={...CARD,revision:4};c.cards.feed({...WANT,revision:4});assert.equal(c.key(),null,'the placed card is still revision 3');
  c.cards.card(next);assert.ok(c.key().includes(',4]'));assert.equal(c.got.at(-1),null);c.cards.ready(c.key());assert.deepEqual(c.got.at(-1),{...next,stage:true});
  const reborn={...CARD,revision:3,generation:'b'.repeat(32)};c.cards.feed(WANT);
  assert.deepEqual(c.calls.at(-1),['clear','card-gone'],'the stage no longer names the placed card');
  c.cards.card(reborn);assert.ok(c.key().includes('bbbb'),'revision 3 again after a control restart still runs');
  c.cards.ready('stale-key');assert.equal(c.got.at(-1),null);c.cards.ready(c.key());assert.deepEqual(c.got.at(-1),{...reborn,stage:true});
});
test('stage card: with no stage in the feed every card passes straight to the gate (older OS)',()=>{
  const c=cards();c.cards.feed(null);c.cards.card(CARD);assert.deepEqual(c.got.at(-1),CARD);
  c.cards.feed({...WANT,publisher:'app_other'});assert.deepEqual(c.got.at(-1),CARD,'a stage for another card does not hold this one');
  c.cards.card(null);assert.equal(c.got.at(-1),null);assert.deepEqual(c.calls,[]);
});

test('stage receipt marker: card.stage only for a ready stage card, only to a control that advertises it',()=>{
  // The real stage layer, card rule, gate and ACK reporter together, on fake frames.
  const sent=[],frames=[];let accepted=true,cards=null;
  const reporter=createAckReporter({send:b=>sent.push(b),cardAccepted:()=>true,stageAccepted:()=>accepted,frame:f=>frames.push(f),setTimer:()=>0,clearTimer:()=>{}});
  const paint=()=>{for(let i=0;i<2;i++)for(const f of frames.splice(0))f();};
  const fake={live:null,key(){return this.live;},show(v){if(this.live)return false;this.live=v.key;return true;},clear(){const k=this.live;this.live=null;if(k)cards.done(k);}};
  cards=createStageCards({stage:fake,gate:createCardGate({reporter,isProtected:()=>false})});
  reporter.committed({indicator_seq:1,voice_seq:0,indicator:'cleared',voice:'cleared'});paint();
  const shown={publisher:'app_boo',id:'playing',revision:3,generation:'a'.repeat(32),state:'shown'};
  cards.card(CARD);paint();assert.deepEqual(sent.at(-1).card,shown,'an ordinary card: no marker');
  cards.card(null);paint();
  cards.feed(WANT);cards.card(CARD);paint();assert.ok(sent.length>0&&!('card' in sent.at(-1)),'stage card before the layer is ready: no receipt at all');
  cards.ready(fake.key());assert.ok(!('card' in sent.at(-1)),'not before its own paint');
  paint();assert.deepEqual(sent.at(-1).card,{...shown,stage:true});
  accepted=false;reporter.visibility();paint();assert.deepEqual(sent.at(-1).card,shown,'a control that does not advertise ack.stage never gets the key');
  accepted=true;reporter.visibility();paint();assert.deepEqual(sent.at(-1).card,{...shown,stage:true});
  fake.clear();assert.ok(!('card' in sent.at(-1)),'teardown: the receipt goes at once');
  paint();assert.ok(!('card' in sent.at(-1)));
  cards.feed(null);paint();assert.ok(!('card' in sent.at(-1)),'and does not come back as a plain card');
  const other={...CARD,publisher:'app_creak',revision:1};cards.card(other);paint();
  assert.deepEqual(sent.at(-1).card,{...shown,publisher:'app_creak',revision:1},'the next ordinary card has no marker');
  for(const junk of ['true',1,{},null])assert.ok(!('stage' in JSON.parse(JSON.stringify((()=>{reporter.card({...other,revision:2,stage:junk});paint();return sent.at(-1).card;})()))),'only boolean true');
});

test('media status transport: one fixed read-only GET, null on any failure',async()=>{
  const seen=[];const ok=(body,status=200)=>async(url,init)=>{seen.push([url,init.method??'GET',init.credentials,init.cache]);return {ok:status===200,status,text:async()=>body};};
  assert.deepEqual(await fetchMediaStatus({fetchImpl:ok(JSON.stringify(PLAYING))}),PLAYING);
  assert.deepEqual(seen,[[MEDIA_STATUS_URL,'GET','omit','no-store']]);assert.equal(MEDIA_STATUS_URL,'/api/media/status');
  assert.equal(await fetchMediaStatus({fetchImpl:ok('{}',503)}),null);assert.equal(await fetchMediaStatus({fetchImpl:ok('nope')}),null);
  assert.equal(await fetchMediaStatus({fetchImpl:ok('[1]')}),null);assert.equal(await fetchMediaStatus({fetchImpl:ok('"'+'x'.repeat(20000)+'"')}),null);
  assert.equal(await fetchMediaStatus({fetchImpl:async()=>{throw new Error('down');}}),null);
});

test('the stage code cannot start playback: only its two media URLs and the status read, no query, no POST',()=>{
  const read=(name)=>readFileSync(new URL('../apps/'+name,import.meta.url),'utf8');
  const code=['stage.js','stage-card.js','stage-status.js'].map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g,'');
  const urls=[...code.matchAll(/['"`](\/[^'"`]*|https?:[^'"`]*|blob:[^'"`]*|data:[^'"`]*)['"`]/g)].map(m=>m[1]).sort();
  assert.deepEqual(urls,['/api/media/status','/api/stage/clip','/api/stage/poster']);
  assert.ok(!/media\/start|media\/stop|method\s*:|['"]POST['"]|XMLHttpRequest|sendBeacon|WebSocket|createObjectURL|autoplay/.test(code));
  assert.equal(CLIP_URL,'/api/stage/clip');assert.equal(POSTER_URL,'/api/stage/poster');
  const app=read('../app.js');assert.ok(!/api\/media|api\/stage/.test(app),'app.js only wires the modules');
  assert.equal([...app.matchAll(/fetchMediaStatus/g)].length,2);
  assert.ok(!/url\(|@import|src\s*:/.test(read('stage.css')),'the stylesheet loads nothing');
});

test('only literal true on the playing stage descriptor waives the label',()=>{
  assert.deepEqual(parseStage({...WANT,without_card:true}),{...WANT,without_card:true});
  for(const flag of [false,null,0,1,'true',[],{}]){
    assert.deepEqual(parseStage({...WANT,without_card:flag}),WANT);
    const r=rig();r.stage.show({...SHOW,withoutCard:flag});
    assert.equal(r.host.children.at(-1).className,'stage-strip');
  }
  assert.deepEqual(parseStage({...WANT,id:'other',without_card:true}),{...WANT,id:'other'});
  assert.deepEqual(parseStage(Object.assign(Object.create({without_card:true}),WANT)),WANT);
  assert.deepEqual(parseStage({...WANT,message:{without_card:true}}),WANT);
});

test('picture-only placement requires matching stage intent, never a plain card receipt',()=>{
  const c=cards(),picture={...CARD,pictureOnly:true};
  c.cards.card(picture);
  assert.deepEqual(c.calls,[]);assert.ok(c.got.every(v=>v===null));
  c.cards.feed({...WANT,revision:4,without_card:true});assert.deepEqual(c.calls,[]);
  c.cards.feed({...WANT,without_card:true});assert.equal(c.calls.at(-1)[1].withoutCard,true);
  assert.equal(c.got.at(-1),null);
  c.cards.ready(c.key());assert.deepEqual(c.got.at(-1),STAGED);
  c.cards.feed(WANT);assert.equal(c.key(),null);assert.equal(c.got.at(-1),null);
  c.cards.feed(null);assert.equal(c.got.at(-1),null);
});

test('waived video and poster omit the strip while retaining paint and teardown',async()=>{
  for(const poster of [false,true]){
    const r=rig();r.stage.show({...SHOW,withoutCard:true});
    assert.deepEqual(r.host.children.map(c=>c.className),['stage-clip']);
    if(poster){
      r.find('video').fire('error');
      assert.deepEqual(r.host.children.map(c=>c.className),['stage-poster','stage-flash']);
      r.find('img').fire('load');
    }else r.find('video').fire('loadeddata');
    r.paint();await settle();assert.deepEqual(r.events,[]);
    r.paint();await settle();assert.deepEqual(r.events,[['ready','k1']]);
    r.stage.clear('withdrawn');gone(r);
    assert.equal(r.events.at(-1)[0],'done');
  }
});
