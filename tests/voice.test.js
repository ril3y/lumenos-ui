import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeIndicator,normalizeVoice,voiceView,glyphView,ERROR_HOLD_MS,SPEECH_LEVEL} from '../apps/voice-state.js';
import {createLevelMeter,BARS,FLOOR} from '../apps/voice-level.js';
import {createAckReporter,ACTIVE_MS,IDLE_MS,FALLBACK_MS} from '../apps/voice-ack.js';
import {createVoiceOverlay,STALE_MS} from '../apps/voice-overlay.js';
import {VOICE_ACK_URL,INDICATOR_URL,postVoiceAck,createIndicatorPoller} from '../apps/voice-transport.js';
import {createDisplayBridge} from '../apps/display-bridge.js';

const V=(state,extra={})=>normalizeVoice({state,request_id:'0123456789abcdef',seq:3,...extra});

// ── state -> view ──────────────────────────────────────────────────────────────────────────────────────────
test('each contract state maps to its view; answered and idle close the modal',()=>{
  const wake=voiceView(V('wake'));
  assert.equal(wake.open,true);assert.equal(wake.mode,'listening');assert.equal(wake.title,'Listening…');
  assert.equal(wake.hint,'Say your request');assert.equal(wake.meter,true);assert.equal(wake.dots,false);
  assert.deepEqual(voiceView(V('listening')),wake,'wake and listening draw the same modal');
  const heard=voiceView(V('listening'),{speechHeard:true});assert.equal(heard.hint,'');assert.notEqual(heard.key,wake.key);
  const think=voiceView(V('thinking',{text:'turn on the porch lights'}));
  assert.equal(think.mode,'thinking');assert.equal(think.title,'Hermes is thinking');assert.equal(think.transcript,'turn on the porch lights');
  assert.equal(think.dots,true);assert.equal(think.meter,false);
  assert.equal(voiceView(V('thinking')).transcript,'','no transcript yet: dots only');
  assert.equal(voiceView(V('thinking',{agent:'Iris'})).title,'Iris is thinking');
  const err=voiceView(V('error'));assert.equal(err.mode,'error');assert.equal(err.title,"Didn't catch that");assert.match(err.hint,/Hey Lumen/);
  assert.equal(voiceView(V('error',{text:"Hermes didn't answer"})).title,"Hermes didn't answer");
  for(const s of ['answered','idle'])assert.deepEqual(voiceView(V(s)),{open:false},s);
  assert.deepEqual(voiceView(null),{open:false});
});
test('error closes after 4 s; a stale feed closes any modal',()=>{
  assert.equal(voiceView(V('error'),{errorAgeMs:0}).open,true);
  assert.equal(voiceView(V('error'),{errorAgeMs:ERROR_HOLD_MS-1}).open,true);
  assert.equal(voiceView(V('error'),{errorAgeMs:ERROR_HOLD_MS}).open,false);
  assert.equal(voiceView(V('thinking'),{stale:true}).open,false);
});
test('voice normalization: unknown states drop, level clamps, text is plain and capped, sending reads as thinking',()=>{
  assert.equal(normalizeVoice({state:'dancing'}),null);assert.equal(normalizeVoice('wake'),null);assert.equal(normalizeVoice([]),null);
  assert.equal(normalizeVoice({state:'sending'}).state,'thinking');
  assert.equal(V('listening',{level:4}).level,1);assert.equal(V('listening',{level:-1}).level,0);assert.equal(V('listening',{level:NaN}).level,null);
  assert.equal(V('thinking',{text:'a\nb\u0007  c'}).text,'a b c');assert.equal(V('thinking',{text:'x'.repeat(500)}).text.length,200);
  assert.equal(V('thinking',{seq:-1}).seq,null);assert.equal(V('thinking',{request_id:'<b>'}).request_id,null);
});
test('mic glyph: listening is calm, recording distinct, a malformed indicator keeps the last good one',()=>{
  const listen=normalizeIndicator({kind:'mic-listening',seq:7}),rec=normalizeIndicator({kind:'mic-recording',seq:8});
  assert.deepEqual(glyphView(listen),{shown:true,kind:'mic-listening',label:'Hey Lumen'});
  assert.deepEqual(glyphView(rec),{shown:true,kind:'mic-recording',label:'Listening'});
  assert.deepEqual(glyphView(normalizeIndicator({kind:null,seq:9})),{shown:false,kind:null,label:''});
  assert.deepEqual(glyphView(normalizeIndicator(null)),{shown:false,kind:null,label:''});
  const bad=normalizeIndicator({kind:'camera',seq:10});assert.equal(bad.valid,false);assert.equal(bad.seq,10);
  assert.equal(glyphView(bad,rec).kind,'mic-recording','never hide a live mic on a parse slip');
  assert.equal(glyphView(normalizeIndicator({kind:'mic-listening',seq:1,label:'Hey Mirror'})).label,'Hey Mirror');
});

// ── level coalescing ──────────────────────────────────────────────────────────────────────────────────────────
test('level: pushes between frames coalesce to the newest; history moves outward from the centre',()=>{
  const m=createLevelMeter();
  m.push(.2);m.push(.9);m.push(1);           // three samples in one frame: one history step, the newest wins
  const a=m.frame(0);assert.equal(a.length,BARS);assert.equal(a[3],1,'centre bar takes the newest at full weight');
  const q=Math.round(FLOOR*32)/32;assert.ok(a[0]===q&&a[6]===q,'older slots are still empty');
  m.push(.5);const b=m.frame(1000);assert.equal(m.frame(2000),null,'at rest: no write');
  assert.ok(b[3]>=.45&&b[3]<=.55,'centre follows the new sample');assert.ok(b[2]>.8&&b[4]===b[2],'previous peak moved one bar out, symmetric');
});
test('level: frames with nothing new return null (no DOM write) and the meter settles',()=>{
  const m=createLevelMeter();m.push(.6);m.frame(0);
  let t=0,writes=0;for(let i=0;i<120;i++){t+=16;if(m.frame(t))writes++;}
  assert.ok(m.settled(),'at rest');assert.equal(m.frame(t+16),null);assert.ok(writes<120);
  m.push(.6);assert.equal(m.settled(),false,'a pending sample is never settled');
});
test('level: attack is faster than release',()=>{
  const up=createLevelMeter();up.frame(0);up.push(1);const rise=up.frame(50)[3];
  const down=createLevelMeter();down.push(1);down.frame(0);down.push(0);const fall=down.frame(50)[3];
  assert.ok(rise-FLOOR>1-fall,`rise ${rise} vs fall ${fall}`);
});

// ── ACK timing (fake clock) ───────────────────────────────────────────────────────────────────────────────────
function clock(){
  let t=0,id=0;const timers=new Map(),frames=[];
  return {
    now:()=>t,
    setTimer:(fn,ms)=>{timers.set(++id,{fn,at:t+ms});return id;},clearTimer:i=>timers.delete(i),
    frame:cb=>frames.push(cb),
    paint(){const run=frames.splice(0);run.forEach(f=>f(t));},           // one animation frame
    advance(ms){const end=t+ms;for(;;){const due=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!due)break;timers.delete(due[0]);t=due[1].at;due[1].fn();}t=end;},
  };
}
test('ACK goes out only after the second frame (the frame that painted the change), not at commit',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push({...b,at:c.now()}),...c});
  r.committed({indicator_seq:4,voice_seq:2,indicator:'shown',voice:'shown',active:true});
  assert.equal(sent.length,0,'not at commit');c.paint();assert.equal(sent.length,0,'not before the paint');
  c.paint();assert.deepEqual(sent,[{indicator_seq:4,voice_seq:2,indicator:'shown',voice:'shown',at:0}]);
});
test('ACK heartbeat: <=1 s while active, <=5 s when idle; a pending commit never leaks into a heartbeat',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push({...b,at:c.now()}),...c});
  r.committed({indicator_seq:1,voice_seq:0,active:true});c.paint();c.paint();
  c.advance(3000);assert.deepEqual(sent.map(s=>s.at),[0,1000,2000,3000]);
  r.committed({indicator_seq:2,voice_seq:0,active:true});c.advance(200);
  assert.equal(sent.at(-1).indicator_seq,1,'seq 2 is not drawn yet');
  c.paint();c.paint();assert.equal(sent.at(-1).indicator_seq,2);
  r.committed({indicator_seq:3,voice_seq:0,active:false});c.paint();c.paint();const n=sent.length;
  c.advance(4999);assert.equal(sent.length,n);c.advance(1);assert.equal(sent.length,n+1,'idle heartbeat at 5 s');
  for(let i=1;i<sent.length;i++)assert.ok(sent[i].at-sent[i-1].at<=IDLE_MS);
  r.stop();c.advance(20000);assert.equal(sent.length,n+1,'stopped');
});
test('ACK: a hidden document (no frames) reports both surfaces hidden after the fallback; a late paint upgrades it',()=>{
  const c=clock(),sent=[];let shown=false;const S={indicator:'shown',voice:'cleared'};
  const r=createAckReporter({send:b=>sent.push(b),isVisible:()=>shown,...c});
  r.committed({indicator_seq:5,voice_seq:1,...S,active:true});c.advance(FALLBACK_MS);
  assert.deepEqual(sent,[{indicator_seq:5,voice_seq:1,indicator:'hidden',voice:'hidden'}]);
  shown=true;r.visibility();c.paint();c.paint();assert.deepEqual(sent.at(-1),{indicator_seq:5,voice_seq:1,indicator:'shown',voice:'cleared'});
  // a frame that is merely late (fallback fired first) still upgrades
  r.committed({indicator_seq:6,voice_seq:1,...S,active:true});c.advance(FALLBACK_MS);assert.equal(sent.at(-1).indicator,'hidden');
  c.paint();c.paint();assert.deepEqual(sent.at(-1),{indicator_seq:6,voice_seq:1,indicator:'shown',voice:'cleared'});
  shown=false;c.advance(ACTIVE_MS);assert.deepEqual(sent.at(-1),{indicator_seq:6,voice_seq:1,indicator:'hidden',voice:'hidden'},'heartbeat re-reads visibility');
  for(const b of sent)assert.ok(!('visible' in b),'no legacy visible boolean');
});
test('ACK: a superseded commit never sends its seq',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:1,active:true});r.committed({indicator_seq:1,voice_seq:2,active:true});
  c.paint();c.paint();c.paint();c.paint();assert.deepEqual(sent.map(s=>s.voice_seq),[2]);
});
test('ACK transport: one endpoint, kiosk CSRF marker, no credentials, failures swallowed',async()=>{
  const calls=[];const ok=await postVoiceAck({indicator_seq:1,voice_seq:2,indicator:'shown',voice:'cleared'},{fetchImpl:async(url,init)=>{calls.push([url,init]);return {ok:true};}});
  assert.equal(ok,true);assert.equal(calls[0][0],VOICE_ACK_URL);assert.equal(calls[0][1].method,'POST');
  assert.equal(calls[0][1].headers['X-LumenOS-Request'],'1');assert.equal(calls[0][1].credentials,'omit');
  assert.deepEqual(JSON.parse(calls[0][1].body),{indicator_seq:1,voice_seq:2,indicator:'shown',voice:'cleared'});
  assert.equal(await postVoiceAck({},{fetchImpl:async()=>{throw Error('down');}}),false);
});

// ── bridge plumbing ───────────────────────────────────────────────────────────────────────────────────────────
test('bridge hands indicator/voice to onVoice (top level or nested), even when the card frame is bad; interval may be a function',async()=>{
  const got=[],waits=[];let body={display:{schema:1,generation:'g',seq:1,entries:[]},indicator:{kind:'mic-listening',seq:1},voice:{state:'wake',seq:1}};
  let n=0;
  const bridge=createDisplayBridge({surface:{apply(f){if(f.bad)throw Error('bad');}},onVoice:v=>got.push(v),
    interval:()=>{waits.push(++n);return 1;},fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify(body)})});
  bridge.start();await new Promise(r=>setTimeout(r,10));
  const {started,...first}=got[0];assert.equal(typeof started,'number');
  assert.deepEqual(first,{indicator:{kind:'mic-listening',seq:1},voice:{state:'wake',seq:1},present:true});
  body={display:{schema:1,generation:'g',seq:2,entries:[],bad:true,indicator:{kind:'mic-recording',seq:2}}};
  await new Promise(r=>setTimeout(r,10));
  assert.equal(got.at(-1).indicator.kind,'mic-recording');assert.equal(got.at(-1).voice,null);assert.equal(got.at(-1).present,true);
  body={display:{schema:1,generation:'g',seq:3,entries:[]}};await new Promise(r=>setTimeout(r,10));
  const {started:_s,...last}=got.at(-1);assert.deepEqual(last,{indicator:null,voice:null,present:false},'an older image: nothing present');
  bridge.stop();assert.ok(waits.length>=2,'interval function read per wait');
});
test('speech threshold is a real level, below a full-scale voice',()=>{assert.ok(SPEECH_LEVEL>0&&SPEECH_LEVEL<.5);});
test('ACK: control takes integer seqs only; an unknown seq sends nothing',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),...c});
  r.committed({indicator_seq:4,voice_seq:null,active:true});c.paint();c.paint();c.advance(3000);assert.deepEqual(sent,[]);
  r.committed({indicator_seq:4,voice_seq:0,indicator:'shown',voice:'cleared',active:true});c.paint();c.paint();assert.deepEqual(sent,[{indicator_seq:4,voice_seq:0,indicator:'shown',voice:'cleared'}]);
});
test('indicator poller: polls the light feed only while active, at the asked cadence; a 404 stops it',async()=>{
  const c=clock(),calls=[],fed=[];let every=200,status=200;
  const p=createIndicatorPoller({intervalFor:()=>every,onFeed:f=>fed.push(f),monotonic:c.now,setTimer:c.setTimer,clearTimer:c.clearTimer,
    fetchImpl:async url=>{calls.push([url,c.now()]);return {ok:status===200,status,text:async()=>JSON.stringify({indicator:{kind:'mic-recording',seq:2},voice:{state:'listening',seq:5,level:.4}})};}});
  const flush=()=>new Promise(r=>setTimeout(r,0));
  p.kick();c.advance(200);await flush();c.advance(200);await flush();
  assert.deepEqual(calls.map(x=>x[1]),[200,400]);assert.equal(calls[0][0],INDICATOR_URL);
  assert.equal(fed[0].indicator.kind,'mic-recording');assert.equal(fed[0].present,true);assert.equal(fed[0].started,200);
  every=undefined;c.advance(5000);await flush();assert.equal(calls.length,2,'idle: no fast polling');
  every=500;p.kick();status=404;c.advance(500);await flush();c.advance(5000);await flush();
  assert.equal(calls.length,3,'404: an image without the light feed is not polled again');p.stop();
});

test('ACK: an unknown surface value is never sent as shown',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:1,indicator:true,voice:'visible',active:true});c.paint();c.paint();
  assert.deepEqual(sent,[{indicator_seq:1,voice_seq:1,indicator:'hidden',voice:'hidden'}]);
});

// ── overlay -> per-surface ACK (contract 7.1; code-lulu HOLD P1 "ACK means host connected") ───────────────────────
class N {
  constructor(tag){this.tag=tag;this.children=[];this.attributes={};this.dataset={};this.hidden=false;this.style={};this._t='';
    const cls=new Set();this.classList={add:(...c)=>c.forEach(x=>cls.add(x)),remove:(...c)=>c.forEach(x=>cls.delete(x)),toggle(){},contains:x=>cls.has(x)};}
  get ownerDocument(){return globalThis.document;}
  get offsetWidth(){return 1;}
  set textContent(v){this._t=String(v);this.children=[];}
  get textContent(){return this._t;}
  append(...n){for(const x of n)this.children.push(typeof x==='string'?new N('#text'):x);}
  replaceChildren(...n){this.children=[];this.append(...n);}
  setAttribute(k,v){this.attributes[k]=String(v);if(k==='hidden')this.hidden=true;}
  getAttribute(k){return this.attributes[k]??null;}
  addEventListener(){}
}
function overlayRig({visible=()=>true}={}){
  globalThis.document={createElement:t=>new N(t),createElementNS:(_n,t)=>new N(t),createTextNode:()=>new N('#text')};
  const c=clock(),sent=[];
  const reporter=createAckReporter({send:b=>sent.push({...b,at:c.now()}),isVisible:visible,frame:c.frame,setTimer:c.setTimer,clearTimer:c.clearTimer});
  const o=createVoiceOverlay({host:new N('div'),reporter,now:c.now,frame:c.frame,setTimer:c.setTimer,clearTimer:c.clearTimer,reducedMotion:()=>true});
  const feed=(kind,iseq,state='idle',vseq=0,extra={})=>o.apply({indicator:{kind,seq:iseq},voice:{state,request_id:state==='idle'?null:'0123456789abcdef',seq:vseq,text:null,level:null,...extra},present:true});
  const paint=()=>{c.paint();c.paint();};
  return {c,sent,o,feed,paint};
}
test('overlay ACK: glyph shown, idle voice cleared (never "shown" for an absent modal)',()=>{
  const {sent,feed,paint}=overlayRig();
  feed('mic-listening',7);paint();
  assert.deepEqual(sent.at(-1),{indicator_seq:7,voice_seq:0,indicator:'shown',voice:'cleared',at:0});
  feed(null,8,'answered',4);paint();
  assert.deepEqual(sent.at(-1),{indicator_seq:8,voice_seq:4,indicator:'cleared',voice:'cleared',at:0},'answered closes: cleared');
});
test('overlay ACK: the 4 s error hold closing the modal flips the same voice seq to hidden; heartbeats never re-confirm it',()=>{
  const {c,sent,feed,paint}=overlayRig();
  feed('mic-listening',3,'error',10,{text:"Hermes didn't answer"});paint();
  assert.equal(sent.at(-1).voice,'shown');
  c.advance(ERROR_HOLD_MS+10);
  const after=sent.filter(b=>b.at>ERROR_HOLD_MS);   // the hold closes at 4005: hidden goes out at once, before any paint
  assert.ok(after.length>0);assert.deepEqual(after.map(b=>[b.voice_seq,b.voice]).at(0),[10,'hidden']);
  feed('mic-listening',3,'error',10,{text:"Hermes didn't answer"});paint();   // the same seq again from a poll
  c.advance(3000);
  for(const b of sent.filter(b=>b.at>ERROR_HOLD_MS))assert.equal(b.voice,'hidden',JSON.stringify(b));
  assert.equal(sent.at(-1).indicator,'shown','the glyph is still drawn');
});
test('overlay ACK: a stale feed flips both surfaces to hidden and heartbeats stay hidden',()=>{
  const {c,sent,feed,paint}=overlayRig();
  feed('mic-recording',2,'thinking',9);paint();
  assert.deepEqual([sent.at(-1).indicator,sent.at(-1).voice],['shown','shown']);
  c.advance(STALE_MS+10);paint();c.advance(3000);
  const late=sent.filter(b=>b.at>STALE_MS);assert.ok(late.length>=3);
  for(const b of late)assert.deepEqual([b.indicator,b.voice],['hidden','hidden'],JSON.stringify(b));
});
test('overlay ACK: hidden document or a renderer that knows the display is asleep sends hidden',()=>{
  let ok=true;const {c,sent,feed,paint}=overlayRig({visible:()=>ok});
  feed('mic-listening',1,'wake',2);paint();assert.equal(sent.at(-1).voice,'shown');
  ok=false;c.advance(ACTIVE_MS);
  assert.deepEqual([sent.at(-1).indicator,sent.at(-1).voice],['hidden','hidden']);
});
test('overlay ACK: a malformed indicator keeps the glyph drawn but is never confirmed shown',()=>{
  const {sent,feed,paint,o}=overlayRig();
  feed('mic-listening',5);paint();assert.equal(sent.at(-1).indicator,'shown');
  feed('camera',6);paint();
  assert.deepEqual([sent.at(-1).indicator_seq,sent.at(-1).indicator],[6,'hidden']);assert.equal(o.surfaces().indicator,'hidden');
  assert.equal(o.activity(),'armed','the glyph itself stays on glass');
});

// ── card receipts (installed apps may play sound only while their card is on glass) ─────────────────────────
const CARD={publisher:'app_boo',id:'playing',revision:3,generation:'0123456789abcdef0123456789abcdef'};
test('card ACK: carried only after the commit that placed it was painted and visible',()=>{
  const c=clock(),sent=[];let shown=true;const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push(b),isVisible:()=>shown,...c});
  r.card(CARD);assert.equal(sent.length,0,'no voice state yet: no seqs to send, nothing goes out');
  r.committed({indicator_seq:1,voice_seq:0,indicator:'cleared',voice:'cleared'});
  c.paint();assert.equal(sent.length,0);c.paint();
  assert.deepEqual(sent.at(-1).card,{...CARD,state:'shown'});
  shown=false;r.visibility();c.advance(FALLBACK_MS);
  assert.equal('card' in sent.at(-1),false,'a hidden page never confirms a card');
});
test('card ACK: a new revision waits for its paint; taking the card away is reported at once',()=>{
  const c=clock(),sent=[];const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:0});r.card(CARD);c.paint();c.paint();
  assert.equal(sent.at(-1).card.revision,3);
  const n=sent.length;r.card({...CARD,revision:4});
  assert.equal(sent.length,n+1,'the old revision is withdrawn immediately');assert.equal('card' in sent.at(-1),false);
  c.paint();c.paint();assert.equal(sent.at(-1).card.revision,4);
  r.card(null);assert.equal('card' in sent.at(-1),false,'removal never waits for a paint');
  c.paint();c.paint();assert.equal('card' in sent.at(-1),false);
});
test('card ACK: malformed cards are never sent',()=>{
  const c=clock(),sent=[];const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:0});
  for(const bad of [{...CARD,generation:'x'},{...CARD,revision:0},{...CARD,publisher:'a/b'},{...CARD,id:''},{publisher:'app_boo'}]){
    r.card(bad);c.paint();c.paint();assert.equal('card' in sent.at(-1),false,JSON.stringify(bad));
  }
});
test('card ACK: voice commits keep the current card',()=>{
  const c=clock(),sent=[];const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:0});r.card(CARD);c.paint();c.paint();
  r.committed({indicator_seq:2,voice_seq:0,indicator:'shown'});c.paint();c.paint();
  assert.deepEqual(sent.at(-1),{indicator_seq:2,voice_seq:0,indicator:'shown',voice:'hidden',card:{...CARD,state:'shown'}});
});
test('card ACK: a live card keeps the 1 s heartbeat even with voice idle (control trusts a receipt for 2 s)',()=>{
  const c=clock(),sent=[];const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push({...b,at:c.now()}),...c});
  r.committed({indicator_seq:1,voice_seq:0,active:false});r.card(CARD);c.paint();c.paint();
  const from=sent.length;c.advance(6000);
  const beats=sent.slice(from-1).filter(s=>s.card);
  for(let i=1;i<beats.length;i++)assert.ok(beats[i].at-beats[i-1].at<=ACTIVE_MS,JSON.stringify(beats.map(b=>b.at)));
  assert.ok(beats.length>=6);
  r.card(null);c.paint();c.paint();const n=sent.length;c.advance(4999);assert.equal(sent.length,n,'no card: back to the 5 s idle cadence');
});
test('card ACK: cardVisible() false at send time leaves the card out; voice surfaces unchanged',()=>{
  const c=clock(),sent=[];let clear=true;const r=createAckReporter({cardAccepted:()=>true,send:b=>sent.push(b),cardVisible:()=>clear,...c});
  r.committed({indicator_seq:1,voice_seq:0,indicator:'shown'});r.card(CARD);c.paint();c.paint();
  assert.ok(sent.at(-1).card);clear=false;c.advance(ACTIVE_MS);
  assert.deepEqual(sent.at(-1),{indicator_seq:1,voice_seq:0,indicator:'shown',voice:'hidden'});
});
test('card ACK: legacy shape unless control advertised the receipt',()=>{
  const c=clock(),sent=[];let ok=false;const r=createAckReporter({send:b=>sent.push(b),cardAccepted:()=>ok,...c});
  r.committed({indicator_seq:1,voice_seq:0,indicator:'shown'});r.card(CARD);c.paint();c.paint();
  assert.deepEqual(Object.keys(sent.at(-1)).sort(),['indicator','indicator_seq','voice','voice_seq']);
  ok=true;c.advance(ACTIVE_MS);assert.ok(sent.at(-1).card,'advertised: the drawn card is confirmed');
  ok=false;c.advance(ACTIVE_MS);assert.equal('card' in sent.at(-1),false,'withdrawn advertisement: legacy again');
});
test('card ACK: the default reporter never sends a card',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),...c});
  r.committed({indicator_seq:1,voice_seq:0});r.card(CARD);c.paint();c.paint();c.advance(3000);
  assert.ok(sent.length&&sent.every(b=>!('card' in b)));
});

test('paint epoch: epoch-only change needs a new double paint and withdraws old proof immediately',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),epochAccepted:()=>true,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'shown',voice:'cleared'});
  c.paint();assert.equal(sent.length,0);c.paint();assert.equal(sent.at(-1).epoch,'a'.repeat(32));
  r.epoch('b'.repeat(32));assert.equal('epoch' in sent.at(-1),false);
  c.paint();assert.equal('epoch' in sent.at(-1),false);c.paint();assert.equal(sent.at(-1).epoch,'b'.repeat(32));
});
test('paint epoch: hidden/fallback/unadvertised commits never prove restoration',()=>{
  const c=clock(),sent=[];let visible=false,accepted=true;
  const r=createAckReporter({send:b=>sent.push(b),isVisible:()=>visible,epochAccepted:()=>accepted,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'shown'});
  c.advance(FALLBACK_MS);assert.equal('epoch' in sent.at(-1),false,'advertised but unpainted hidden fallback');
  c.advance(ACTIVE_MS*3);assert.ok(sent.length>=4);
  assert.ok(sent.every(b=>!('epoch' in b)&&b.indicator==='hidden'),'hidden fallback heartbeats cannot prove restoration');
  // Even if a throttled browser delivers rAF while hidden, visibility still gates proof.
  c.paint();c.paint();c.advance(ACTIVE_MS);assert.ok(sent.every(b=>!('epoch' in b)));
  visible=true;r.visibility();const from=sent.length;c.advance(ACTIVE_MS);
  assert.ok(sent.length>from,'heartbeat after visibility returns, before repaint');
  assert.ok(sent.slice(from).every(b=>!('epoch' in b)),'old paint/fallback cannot confirm a newly visible page');
  c.paint();c.paint();assert.equal(sent.at(-1).epoch,'a'.repeat(32));
  accepted=false;r.epoch(null);assert.equal('epoch' in sent.at(-1),false);
  assert.deepEqual(Object.keys(sent.at(-1)).sort(),['indicator','indicator_seq','voice','voice_seq']);
});
test('paint epoch: takeover support stays fresh at idle, malformed and withdrawn epochs stay legacy',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push({...b,at:c.now()}),epochAccepted:()=>true,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'cleared',voice:'cleared'});c.paint();c.paint();
  c.advance(6000);assert.equal(sent.length,7);assert.ok(sent.every(x=>x.epoch==='a'.repeat(32)));
  r.epoch('bad');assert.equal('epoch' in sent.at(-1),false);c.paint();c.paint();
  const count=sent.length;c.advance(4999);assert.equal(sent.length,count);
});


test('paint epoch: change between rAF callbacks discards the earlier epoch paint',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),epochAccepted:()=>true,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'shown'});
  c.paint();r.epoch('b'.repeat(32));c.paint();
  assert.equal(sent.length,0,'old second frame cannot land the superseded epoch');
  c.paint();assert.equal(sent.at(-1).epoch,'b'.repeat(32));assert.ok(sent.every(b=>b.epoch!=='a'.repeat(32)));
});
test('paint epoch: an indicator commit mid-rAF replaces the epoch commit with its new seq',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push(b),epochAccepted:()=>true,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'shown'});c.paint();c.paint();
  r.epoch('b'.repeat(32));c.paint();
  r.committed({indicator_seq:2,voice_seq:2,indicator:'shown'});c.paint();
  assert.ok(sent.every(b=>b.epoch!=='b'.repeat(32)),'stale second rAF cannot confirm the old indicator seq');
  c.paint();assert.deepEqual([sent.at(-1).indicator_seq,sent.at(-1).epoch],[2,'b'.repeat(32)]);
  assert.ok(sent.every(b=>b.epoch!=='b'.repeat(32)||b.indicator_seq===2));
});
test('paint epoch: heartbeat while a newer indicator awaits paint omits the epoch even when unchanged',()=>{
  const c=clock(),sent=[];const r=createAckReporter({send:b=>sent.push({...b,at:c.now()}),epochAccepted:()=>true,...c});
  r.epoch('a'.repeat(32));r.committed({indicator_seq:1,voice_seq:2,indicator:'shown',active:true});c.paint();c.paint();
  c.advance(ACTIVE_MS-100);r.committed({indicator_seq:2,voice_seq:2,indicator:'shown',active:true});c.advance(100);
  assert.equal(sent.at(-1).indicator_seq,1,'last painted seq is still the heartbeat baseline');
  assert.equal('epoch' in sent.at(-1),false,'a full-surface restoration proof waits for the new commit');
  c.advance(FALLBACK_MS-100);assert.equal('epoch' in sent.at(-1),false,'fallback is not a paint');
  c.paint();c.paint();assert.deepEqual([sent.at(-1).indicator_seq,sent.at(-1).epoch],[2,'a'.repeat(32)]);
});
