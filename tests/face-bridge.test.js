import test from 'node:test';
import assert from 'node:assert/strict';
import {createDisplayBridge} from '../apps/display-bridge.js';
const frame={schema:1,generation:'g',seq:1,entries:[]};
function harness(){
  const state={tag:'r1',face:{schema:1,marker:'one'},faceStatus:200,faceBody:null,requests:[],faces:[],t:0};
  const fetchImpl=async(path)=>{state.requests.push(path);
    if(path.split('?')[0]==='/api/face'){const body=state.faceBody??JSON.stringify({tag:state.tag,face:state.face});return {ok:state.faceStatus===200,text:async()=>body};}
    const reply={display:frame,settings:{}};if(state.tag!==undefined)reply.face_tag=state.tag;return {ok:true,text:async()=>JSON.stringify(reply)};};
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,now:()=>state.t,onFace:(face,tag)=>state.faces.push([face?.marker??face,tag])});
  return {state,bridge,tick:()=>new Promise(r=>setTimeout(r,15))};
}
const faceCalls=s=>s.requests.filter(p=>p.split('?')[0]==='/api/face').length;
test('fetches /api/face at boot and only when face_tag changes',async()=>{
  const {state,bridge,tick}=harness();bridge.start();await tick();
  assert.deepEqual(state.faces,[['one','r1']]);const n=faceCalls(state);assert.equal(n,1);
  await tick();assert.equal(faceCalls(state),1,'same tag: no refetch');
  state.tag='p4';state.face={schema:1,marker:'preview'};await tick();assert.deepEqual(state.faces.at(-1),['preview','p4']);
  bridge.stop();assert.equal(faceCalls(state),2);
});
test('no face_tag (older image) gives DEFAULT once and never fetches; a malformed tag is treated the same',async()=>{
  const {state,bridge,tick}=harness();state.tag=undefined;bridge.start();await tick();await tick();
  assert.deepEqual(state.faces,[[null,null]]);assert.equal(faceCalls(state),0);
  state.tag='x<script>';await tick();assert.deepEqual(state.faces,[[null,null]]);bridge.stop();
});
test('a failed or oversize fetch keeps the last good face and retries after 10 s',async()=>{
  const {state,bridge,tick}=harness();bridge.start();await tick();
  state.tag='r2';state.faceStatus=503;await tick();await tick();assert.deepEqual(state.faces,[['one','r1']]);
  const tries=faceCalls(state);await tick();assert.equal(faceCalls(state),tries,'no hammering');
  state.faceStatus=200;state.faceBody='x'.repeat(65537);state.t=10001;await tick();assert.deepEqual(state.faces,[['one','r1']]);
  state.faceBody=null;state.face={schema:1,marker:'two'};state.t=20002;await tick();assert.deepEqual(state.faces.at(-1),['two','r2']);
  bridge.stop();
});
test('the 64 KiB cap counts UTF-8 bytes, not characters',async()=>{
  const {state,bridge,tick}=harness();state.face={schema:1,marker:'界'.repeat(30000)};bridge.start();
  try{
    await tick();await tick();assert.deepEqual(state.faces,[],'~90 KB of 3-byte characters in 30k characters refuses');
    state.face={schema:1,marker:'界'.repeat(20000)};state.t=10001;await tick();await tick();assert.equal(state.faces.length,1,'~60 KB passes');
  }finally{bridge.stop();}
});

/* Preview lifetime and daemon generations (code-lulu review 8ef5229 P1). /api/face replies {tag, face, expires_in_ms}. */
function previewHarness(){
  const s={gen:'g1',tag:'r1',face:{marker:'stored'},expires:undefined,offline:false,faceDelay:null,requests:[],faces:[],t:0,mono:0};
  const fetchImpl=async(path)=>{
    if(s.offline)throw Error('daemon down');s.requests.push(path);
    if(path.split('?')[0]==='/api/face'){
      const reply={tag:s.replyTag??s.tag,face:s.face};if(s.expires!==undefined)reply.expires_in_ms=s.expires;const body=JSON.stringify(reply);
      if(s.faceDelay)await s.faceDelay;return {ok:true,text:async()=>body};
    }
    return {ok:true,text:async()=>JSON.stringify({display:{schema:1,generation:s.gen,seq:1,entries:[]},settings:{},face_tag:s.tag})};
  };
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,now:()=>s.t,monotonic:()=>s.mono,onFace:(face,tag)=>s.faces.push([face?.marker??face,tag])});
  return {s,bridge,tick:()=>new Promise(r=>setTimeout(r,15))};
}
test('restart/generation collision: preview-A p1 in gen1, then preview-B p1 in gen2 shows B',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    s.tag='p1';s.face={marker:'preview-A'};s.expires=90000;bridge.start();await tick();
    assert.deepEqual(s.faces.at(-1),['preview-A','p1']);
    s.gen='g2';s.face={marker:'preview-B'};await tick();
    assert.deepEqual(s.faces.at(-1),['preview-B','p1'],'same tag, new generation refetches');
    s.gen='g3';s.tag='r1';s.face={marker:'stored'};s.expires=null;await tick();
    assert.deepEqual(s.faces.at(-1),['stored','r1']);
    s.gen='g4';s.face={marker:'stored-again'};await tick();
    assert.deepEqual(s.faces.at(-1),['stored-again','r1'],'a stored tag is generation-bound too');
  }finally{bridge.stop();}
});
test('outage + expiry: the daemon is down and the deadline passes -> the stored face comes back',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    bridge.start();await tick();assert.deepEqual(s.faces,[['stored','r1']]);
    s.tag='p2';s.face={marker:'preview'};s.expires=30000;s.mono=1000;await tick();assert.deepEqual(s.faces.at(-1),['preview','p2']);
    s.offline=true;s.mono=30999;await tick();assert.deepEqual(s.faces.at(-1),['preview','p2'],'not yet: deadline is 31000');
    s.mono=31000;await tick();assert.deepEqual(s.faces.at(-1),['stored','r1'],'restored locally with the daemon down');
    const n=s.faces.length;await tick();assert.equal(s.faces.length,n,'restored once');
  }finally{bridge.stop();}
});
test('a preview with no stored face yet falls back to DEFAULT; a missing expires_in_ms is capped at 120 s',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    s.tag='p3';s.face={marker:'preview'};bridge.start();await tick();assert.deepEqual(s.faces,[['preview','p3']]);
    s.offline=true;s.mono=119999;await tick();assert.deepEqual(s.faces.at(-1),['preview','p3']);
    s.mono=120000;await tick();assert.deepEqual(s.faces.at(-1),[null,null],'DEFAULT');
  }finally{bridge.stop();}
});
test('an expires_in_ms above the 120 s promise is capped locally',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    bridge.start();await tick();s.tag='p4';s.face={marker:'preview'};s.expires=3600000;await tick();
    s.mono=120000;await tick();assert.deepEqual(s.faces.at(-1),['stored','r1']);
  }finally{bridge.stop();}
});
test('a delayed /api/face reply is discarded once the generation changed',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    s.tag='p1';s.face={marker:'preview-A'};s.expires=60000;let release;s.faceDelay=new Promise(r=>{release=r;});
    bridge.start();await tick();assert.deepEqual(s.faces,[],'in flight');
    s.gen='g2';await tick();                      // the frame moved on while gen1/p1 is still in flight
    s.faceDelay=null;s.face={marker:'preview-B'};release();await tick();await tick();
    assert.ok(!s.faces.some(([m])=>m==='preview-A'),JSON.stringify(s.faces));
    assert.deepEqual(s.faces.at(-1),['preview-B','p1']);
  }finally{bridge.stop();}
});
test('a reply carrying another tag than the frame asked for is not applied under the frame tag',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    bridge.start();await tick();assert.deepEqual(s.faces,[['stored','r1']]);
    s.replyTag='r1';s.tag='p9';s.face={marker:'mislabelled'};await tick();await tick();
    assert.deepEqual(s.faces,[['stored','r1']],'r1 reply is not applied as p9');
    delete s.replyTag;s.t=10001;await tick();assert.deepEqual(s.faces.at(-1),['mislabelled','p9'],'retried after 10 s');
  }finally{bridge.stop();}
});
test('repeated reads of the same p-tag after local expiry neither re-apply nor renew it',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    bridge.start();await tick();s.tag='p5';s.face={marker:'preview'};s.expires=10000;await tick();
    assert.deepEqual(s.faces.at(-1),['preview','p5']);
    s.mono=10000;await tick();assert.deepEqual(s.faces.at(-1),['stored','r1']);
    const n=s.faces.length,fetched=faceCalls(s);
    for(let i=0;i<5;i++){s.mono+=1000;await tick();}
    assert.equal(s.faces.length,n,'not re-applied');assert.equal(faceCalls(s),fetched,'not refetched (no renewal)');
    s.tag='p6';s.face={marker:'next'};await tick();assert.deepEqual(s.faces.at(-1),['next','p6'],'a new preview still applies');
  }finally{bridge.stop();}
});
test('legacy /api/face reply without expires_in_ms (and without tag) still applies',async()=>{
  const s={requests:[],faces:[]};
  const fetchImpl=async(path)=>{s.requests.push(path);
    return {ok:true,text:async()=>JSON.stringify(path.split('?')[0]==='/api/face'?{face:{marker:'legacy'}}:{display:{schema:1,generation:'g',seq:1,entries:[]},settings:{},face_tag:'r3'})};};
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,onFace:(f,t)=>s.faces.push([f?.marker??f,t])});
  try{bridge.start();await new Promise(r=>setTimeout(r,15));assert.deepEqual(s.faces,[['legacy','r3']]);}finally{bridge.stop();}
});
test('a failed fetch while a stored face is shown keeps it (permanent faces are unchanged)',async()=>{
  const {s,bridge,tick}=previewHarness();
  try{
    bridge.start();await tick();s.gen='g2';s.offline=true;s.mono=500000;for(let i=0;i<3;i++)await tick();
    assert.deepEqual(s.faces,[['stored','r1']]);
  }finally{bridge.stop();}
});

/* Schema negotiation (face-pages spec 8.1): API4 asks for schema 2 on both requests; an API3 platform ignores it. */
test('API4 negotiation: /api/display and /api/face both carry ?schema=2 and nothing else; generation is reported',async()=>{
  const {s,bridge,tick}=previewHarness();const gens=[];
  const b2=createDisplayBridge({surface:{apply(){}},interval:1,now:()=>0,monotonic:()=>0,onGeneration:g=>gens.push(g),onFace:()=>{},
    fetchImpl:async(path,init)=>{s.requests.push([path,init.headers?.['X-LumenOS-Layout']??null]);
      return {ok:true,text:async()=>JSON.stringify(path.startsWith('/api/face')?{tag:'r1',face:{marker:'x'}}:{display:{schema:1,generation:'g7',seq:1,entries:[]},settings:{},face_tag:'r1'})};}});
  try{
    b2.start();await tick();
    const paths=[...new Set(s.requests.map(r=>r[0]))].sort();
    assert.deepEqual(paths,['/api/display?schema=2','/api/face?schema=2']);
    assert.ok(s.requests.filter(r=>r[0].startsWith('/api/display')).every(r=>r[1]==='regions-v2'),'layout header kept');
    assert.equal(gens[0],'g7');
  }finally{b2.stop();bridge.stop();}
});

test('API3 fallback: a platform that ignores ?schema=2 delivers schema 1, rendered as one Home page with no rules',async()=>{
  const {normalizeFace}=await import('../apps/face-layout.js');const {activePage}=await import('../apps/face-rules.js');
  const {defaultFace}=await import('../apps/face-default.js');
  const got=[];const legacy=defaultFace();
  // An API3 proxy routes by path only: whatever the query, /face answers the schema-1 document.
  const b=createDisplayBridge({surface:{apply(){}},interval:1,now:()=>0,monotonic:()=>0,onFace:(face,tag)=>got.push([face,tag]),
    fetchImpl:async(path)=>({ok:true,text:async()=>JSON.stringify(path.split('?')[0]==='/api/face'?{tag:'r2',face:legacy}:{display:{schema:1,generation:'g',seq:1,entries:[]},settings:{},face_tag:'r2'})})});
  try{
    b.start();await new Promise(r=>setTimeout(r,15));
    assert.equal(got.length,1);assert.equal(got[0][0].schema,1);
    const plan=normalizeFace(got[0][0]);assert.deepEqual(plan.pages.map(p=>p.id),['home']);
    for(const minute of [0,570,1380])assert.deepEqual((({page,asleep,why})=>({page,asleep,why}))(activePage(plan.face,{day:1,minute,clockValid:true},{state:'present',monoS:1,generation:'g',lastMotionAgeS:0},null)),
      {page:'home',asleep:false,why:'home'},'no rules at minute '+minute);
  }finally{b.stop();}
});

test('bridge reports whether control advertises the card receipt (feed ack.card), false on failure',async()=>{
  const feeds=[{display:{schema:1,generation:'a'.repeat(32),seq:1,entries:[]},ack:{card:true}},
    {display:{schema:1,generation:'a'.repeat(32),seq:2,entries:[]}},null,
    {display:{schema:1,generation:'a'.repeat(32),seq:3,entries:[]},ack:{card:'yes'}}];
  const seen=[];let i=0;
  const fetchImpl=async(url)=>{
    if(!String(url).includes('/api/display'))return {ok:false,status:404,text:async()=>''};
    const f=feeds[i++];return f?{ok:true,text:async()=>JSON.stringify(f)}:{ok:false,status:503,text:async()=>''};};
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,now:()=>0,monotonic:()=>0,onFace:()=>{},onAck:a=>seen.push(a.card)});
  bridge.start();
  for(let n=0;n<200&&seen.length<4;n++)await new Promise(r=>setTimeout(r,2));
  bridge.stop();
  assert.deepEqual(seen.slice(0,4),[true,false,false,false]);
});

test('bridge negotiates epoch explicitly, validates paint epoch and withdraws on failure',async()=>{
  const frame={schema:1,generation:'a'.repeat(32),seq:1,entries:[]};
  const feeds=[{display:{...frame,paint_epoch:'b'.repeat(32)},ack:{epoch:true}},
    {display:{...frame,paint_epoch:'bad'},ack:{epoch:true}},
    {display:frame,ack:{epoch:'true'}},null];
  const seen=[];let i=0;
  const fetchImpl=async(url)=>{
    if(!String(url).includes('/api/display'))return {ok:false,status:404,text:async()=>''};
    const f=feeds[i++];return f?{ok:true,text:async()=>JSON.stringify(f)}:{ok:false,status:503,text:async()=>''};};
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,onFace:()=>{},
    onAck:a=>seen.push([a.epoch,a.paint_epoch])});
  bridge.start();for(let n=0;n<200&&seen.length<4;n++)await new Promise(r=>setTimeout(r,2));bridge.stop();
  assert.deepEqual(seen.slice(0,4),[[true,'b'.repeat(32)],[true,null],[false,null],[false,null]]);
});


test('bridge applies epoch negotiation before voice and surface commits in each successful poll',async()=>{
  const calls=[];let i=0;
  const feeds=[
    {ack:{epoch:true},display:{schema:1,generation:'a'.repeat(32),paint_epoch:'b'.repeat(32),seq:1,entries:[]},indicator:{kind:'mic-listening',seq:1}},
    {ack:{epoch:false},display:{schema:1,generation:'a'.repeat(32),paint_epoch:'c'.repeat(32),seq:2,entries:[]},indicator:{kind:'mic-recording',seq:2}},
  ];
  const bridge=createDisplayBridge({interval:1,onFace:()=>{},
    surface:{apply:frame=>calls.push(['surface',frame.seq])},
    onAck:ack=>calls.push(['ack',ack.epoch,ack.paint_epoch]),
    onVoice:voice=>calls.push(['voice',voice.indicator?.seq]),
    fetchImpl:async()=>{const feed=feeds[i++];return feed?{ok:true,text:async()=>JSON.stringify(feed)}:{ok:false,status:503,text:async()=>''};}});
  try{
    bridge.start();for(let n=0;n<200&&calls.length<6;n++)await new Promise(r=>setTimeout(r,2));
    assert.deepEqual(calls.slice(0,6),[['ack',true,'b'.repeat(32)],['voice',1],['surface',1],['ack',false,'c'.repeat(32)],['voice',2],['surface',2]]);
  }finally{bridge.stop();}
});
