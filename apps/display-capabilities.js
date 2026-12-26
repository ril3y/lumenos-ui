/* Renderer support evidence and image availability (media-v1 "Renderer support evidence").
 *
 * Two directions, kept apart:
 *   - What THIS code can draw (supports {image_v1, gallery_v1, clock_v1}) is reported to control by echoing a fresh
 *     root-issued challenge from an ordinary successful display poll: POST /api/display/capabilities, at most once per
 *     MIN_INTERVAL_MS. It describes code, not availability, so registration cannot deadlock on its own result.
 *   - Whether images may be shown NOW is control's display.assets {schema:1, images, galleries}: store/serving health
 *     plus fresh matching evidence. The renderer never invents a true value and clears it on a failed poll.
 *
 * Fencing: renderer_generation is random per page life and seq strictly increases, across outages too. A control
 * without challenges (older image) gets nothing; a 404 pauses sending until control's display.generation changes.
 * Pure apart from the injected post/random/clock; no DOM. */
export const CAPABILITIES_URL='/api/display/capabilities',MIN_INTERVAL_MS=2000;
export const SUPPORTS=Object.freeze({image_v1:true,gallery_v1:true,clock_v1:true});
const HEX32=/^[0-9a-f]{32}$/;
const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

export async function postCapabilities(body,{fetchImpl=fetch,timeoutMs=1500}={}){
  const pending=new AbortController(),timeout=setTimeout(()=>pending.abort(),timeoutMs);
  try{
    const response=await fetchImpl(CAPABILITIES_URL,{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},
      body:JSON.stringify(body),credentials:'omit',cache:'no-store',signal:pending.signal});
    return response?.status??0;
  }catch{return 0;}
  finally{clearTimeout(timeout);}
}

export function randomHex32(cryptoImpl=globalThis.crypto){
  const bytes=new Uint8Array(16);cryptoImpl.getRandomValues(bytes);
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}

/* challenge: display.capability_challenge, or undefined/null. Valid only as the exact pinned shape. */
export function parseChallenge(v){
  if(!isObj(v)||v.schema!==1||!HEX32.test(v.id)||!Number.isSafeInteger(v.expires_in_ms)||v.expires_in_ms<=0||v.expires_in_ms>2500)return null;
  if(Object.keys(v).length!==3)return null;
  return v.id;
}
/* display.assets -> {images, galleries}; anything else (absent, malformed) is false for both. */
export function parseAssets(v){
  if(!isObj(v)||v.schema!==1||typeof v.images!=='boolean'||typeof v.galleries!=='boolean')return {images:false,galleries:false};
  return {images:v.images,galleries:v.images&&v.galleries};
}

export function createCapabilityReporter({post=postCapabilities,supports=SUPPORTS,now=()=>performance.now(),generation=randomHex32}={}){
  const renderer=generation();
  let seq=0,lastSent=-Infinity,inflight=false,pausedFor=undefined,controlGeneration=undefined,stopped=false;
  const used=new Set();                              // challenges already echoed (never twice)
  return {
    renderer_generation:renderer,
    /* Called after every successful display poll with control's challenge and display.generation. */
    async observe({challenge,controlGeneration:gen}){
      if(stopped)return 'stopped';
      if(gen!==controlGeneration){controlGeneration=gen;if(pausedFor!==undefined&&pausedFor!==gen)pausedFor=undefined;}
      if(pausedFor!==undefined)return 'paused';
      const id=parseChallenge(challenge);
      if(!id)return 'no_challenge';
      if(used.has(id))return 'used';
      if(inflight)return 'busy';
      const t=now();
      if(t-lastSent<MIN_INTERVAL_MS)return 'too_soon';
      used.add(id);if(used.size>32)used.delete(used.values().next().value);
      lastSent=t;seq+=1;inflight=true;
      const body={schema:1,renderer_generation:renderer,seq,challenge:id,
        supports:{image_v1:supports.image_v1===true,gallery_v1:supports.gallery_v1===true,clock_v1:supports.clock_v1===true}};
      try{
        const status=await post(body);
        if(status===404){pausedFor=controlGeneration;return 'paused';}
        return status===200?'sent':'failed';
      }finally{inflight=false;}
    },
    stop(){stopped=true;},
  };
}
