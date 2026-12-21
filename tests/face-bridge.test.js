import test from 'node:test';
import assert from 'node:assert/strict';
import {createDisplayBridge} from '../apps/display-bridge.js';
const frame={schema:1,generation:'g',seq:1,entries:[]};
function harness(){
  const state={tag:'r1',face:{schema:1,marker:'one'},faceStatus:200,faceBody:null,requests:[],faces:[],t:0};
  const fetchImpl=async(path)=>{state.requests.push(path);
    if(path==='/api/face'){const body=state.faceBody??JSON.stringify({tag:state.tag,face:state.face});return {ok:state.faceStatus===200,text:async()=>body};}
    const reply={display:frame,settings:{}};if(state.tag!==undefined)reply.face_tag=state.tag;return {ok:true,text:async()=>JSON.stringify(reply)};};
  const bridge=createDisplayBridge({surface:{apply(){}},fetchImpl,interval:1,now:()=>state.t,onFace:(face,tag)=>state.faces.push([face?.marker??face,tag])});
  return {state,bridge,tick:()=>new Promise(r=>setTimeout(r,15))};
}
const faceCalls=s=>s.requests.filter(p=>p==='/api/face').length;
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
