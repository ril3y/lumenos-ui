/* code-lulu's bridge-replay.mjs (review face-editor-8ef5229, P1), kept as a regression. Adapted to the new delivery
 * contract: /api/face replies {tag, face, expires_in_ms}, and the bridge's monotonic clock is injected next to `now`.
 * Original: preview-A/p1 stayed after a generation change to preview-B/p1, and stayed past 120 s with the daemon down. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createDisplayBridge} from '../apps/display-bridge.js';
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
