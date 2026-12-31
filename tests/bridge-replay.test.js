/* code-lulu's bridge-replay.mjs (review face-editor-8ef5229, P1), kept as a regression. Adapted to the new delivery
 * contract: /api/face replies {tag, face, expires_in_ms}, and the bridge's monotonic clock is injected next to `now`.
 * Original: preview-A/p1 stayed after a generation change to preview-B/p1, and stayed past 120 s with the daemon down. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createDisplayBridge,DISPLAY_URL} from '../apps/display-bridge.js';
const wait=()=>new Promise(r=>setTimeout(r,20));
for(const shape of ['expires_in_ms','legacy']){
  test(`bridge replay (${shape} reply): restart with a new p1 shows B; 120 s offline restores DEFAULT`,async()=>{
    let now=0,generation='one',marker='preview-A',offline=false;const faces=[];
    const bridge=createDisplayBridge({surface:{apply(){}},interval:1,now:()=>now,monotonic:()=>now,onFace:(doc,tag)=>faces.push({marker:doc?.marker,tag}),fetchImpl:async path=>{
      if(offline)throw Error('synthetic daemon unavailable');
      const face={tag:'p1',face:{marker},...(shape==='legacy'?{}:{expires_in_ms:120000})};
      return {ok:true,text:async()=>JSON.stringify(path.split('?')[0]==='/api/face'?face:{display:{schema:1,generation,seq:1,entries:[]},settings:{},face_tag:'p1'})};
    }});
    try{
      bridge.start();await wait();generation='two';marker='preview-B';await wait();
      assert.deepEqual(faces,[{marker:'preview-A',tag:'p1'},{marker:'preview-B',tag:'p1'}],'restart with new p1');
      offline=true;now=120001;await wait();
      assert.deepEqual(faces.at(-1),{marker:undefined,tag:null},'after 120 s while offline: DEFAULT (no stored face was ever cached)');
    }finally{bridge.stop();}
  });
}
/* Full-screen app stage: the feed's `stage` is replayed through the bridge. It is reported before the cards of the
 * same frame, strictly parsed, null when absent (an older OS) and null as soon as a poll fails. */
test('bridge replay: stage is delivered before the cards, parsed strictly, and dropped on feed failure',async()=>{
  const STAGE={publisher:'app_boo',id:'playing',revision:2,seconds:6};
  let feed={},offline=false,status=200;const seen=[],order=[],acks=[];
  const bridge=createDisplayBridge({surface:{apply(){order.push('cards');}},interval:1,onStage:(v)=>{seen.push(v);order.push('stage');},onAck:(a)=>acks.push(a),fetchImpl:async(path)=>{
    if(offline)throw Error('synthetic daemon unavailable');
    assert.ok(path===DISPLAY_URL||path.startsWith('/api/face'),path);
    return {ok:status===200,text:async()=>JSON.stringify({display:{schema:1,generation:'g',seq:1,entries:[]},settings:{},...feed})};
  }});
  const next=async(value)=>{feed=value;seen.length=0;await wait();assert.ok(seen.length>0,'polled');return seen.at(-1);};
  try{
    bridge.start();await wait();
    assert.ok(seen.length>0&&seen.every(v=>v===null),'absent key (older OS): null on every poll');
    assert.deepEqual(order.slice(0,2),['stage','cards']);
    assert.deepEqual(await next({stage:STAGE}),STAGE);
    assert.deepEqual(await next({stage:{...STAGE,token:'ignored'}}),STAGE,'only the four fields are passed on');
    assert.equal(await next({stage:null}),null);
    for(const bad of [{...STAGE,publisher:'agent'},{...STAGE,revision:'2'},{...STAGE,revision:0},{...STAGE,seconds:16},{...STAGE,seconds:0},{...STAGE,id:'../x'},[STAGE],'app_boo',true])
      assert.equal(await next({stage:bad}),null,JSON.stringify(bad));
    assert.deepEqual(await next({stage:STAGE}),STAGE);
    feed={stage:STAGE,ack:{card:true,stage:true}};await wait();assert.equal(acks.at(-1).stage,true,'ack.stage advertised');
    feed={stage:STAGE,ack:{card:true,stage:1}};await wait();assert.equal(acks.at(-1).stage,false);
    offline=true;seen.length=0;await wait();assert.ok(seen.length>0&&seen.every(v=>v===null),'feed down: stage cleared');assert.equal(acks.at(-1).stage,false);
    offline=false;assert.deepEqual(await next({stage:STAGE}),STAGE);
    status=503;seen.length=0;await wait();assert.ok(seen.length>0&&seen.every(v=>v===null),'refused poll: stage cleared');
  }finally{bridge.stop();}
});
