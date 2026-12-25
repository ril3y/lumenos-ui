/* Renderer ACK transport: the only place that knows the endpoint (contract section 3, "paired renderer ACK").
 * POST on the existing kiosk channel, same shape as the dismissal proxy (/api/display/dismiss -> control /dismiss):
 * same origin, no credentials, the X-LumenOS-Request CSRF marker, JSON body {indicator_seq, voice_seq, visible}.
 * Control (feat/voice-control-claude): lumenos-web proxies POST /api/display/ack -> control /ack, body exactly
 * {indicator_seq:int, voice_seq:int, visible:bool}, and GET /api/display/indicator -> control /indicator, the light
 * feed with only {indicator, voice} (no cards, no face) that the kiosk polls fast while voice is active. */
export const VOICE_ACK_URL='/api/display/ack',INDICATOR_URL='/api/display/indicator';
export async function postVoiceAck(body,{fetchImpl=fetch,timeoutMs=1500}={}){
  const pending=new AbortController(),timeout=setTimeout(()=>pending.abort(),timeoutMs);
  try{
    const response=await fetchImpl(VOICE_ACK_URL,{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},
      body:JSON.stringify(body),credentials:'omit',cache:'no-store',signal:pending.signal});
    return !!response?.ok;
  }catch{return false;}
  finally{clearTimeout(timeout);}
}

/* Light indicator poll. Runs only while intervalFor() returns a number (voice active or armed); the full display
 * poll keeps carrying the same fields at 1 s regardless. One request at a time, 1.5 s abort, 16 KiB cap. A 404 (an
 * image whose web proxy has no light feed) stops the poller for good: the display poll still drives the glyph. */
export function createIndicatorPoller({onFeed,intervalFor,fetchImpl=fetch,monotonic=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}){
  let timer=null,busy=false,stopped=false,gone=false;
  async function poll(){
    timer=null;if(stopped||gone||busy)return;
    if(typeof intervalFor()!=='number')return;          // idle: nothing to poll fast for; kick() restarts
    busy=true;const started=monotonic(),pending=new AbortController(),timeout=setTimer(()=>pending.abort(),1500);
    try{
      const response=await fetchImpl(INDICATOR_URL,{cache:'no-store',credentials:'omit',signal:pending.signal});
      if(response.status===404){gone=true;return;}
      if(!response.ok)throw Error('indicator unavailable');
      const raw=await response.text();if(raw.length>16384)throw Error('indicator feed too large');
      const value=JSON.parse(raw);
      if(!stopped&&value&&typeof value==='object')onFeed({indicator:value.indicator??null,voice:value.voice??null,present:true,started});
    }catch{}
    finally{clearTimer(timeout);busy=false;schedule();}
  }
  function schedule(){
    if(stopped||gone||timer!==null)return;const ms=intervalFor();
    if(typeof ms==='number')timer=setTimer(poll,ms);
  }
  return {kick:schedule,stop(){stopped=true;if(timer!==null)clearTimer(timer);timer=null;}};
}
