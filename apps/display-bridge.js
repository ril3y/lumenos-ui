/* Fixed same-origin kiosk bridge. No LAN token/password is exposed to the face.
 * Face delivery (spec 6.6): /api/display carries face_tag ("r<revision>" stored, "p<preview>" temporary) and
 * display.generation (one per daemon life). The bridge fetches /api/face {tag, face, expires_in_ms} at boot and
 * whenever (generation, tag) changes: one request at a time, 2.5 s abort, 64 KiB (UTF-8 bytes) cap. A reply that
 * lands after (generation, tag) moved on, or whose tag is not the one asked for, is discarded.
 * No tag (an older image) -> onFace(null): DEFAULT. A failed fetch keeps the last good face; retried after 10 s.
 * Previews: a p-tag face holds until a local monotonic deadline (expires_in_ms, at most 120 s; a legacy reply
 * without it gets the 120 s cap). At the deadline the bridge restores the last stored (r-tag) face, or DEFAULT,
 * on its own clock even if the daemon is down, and remembers that (generation, tag) as spent: later polls that
 * still carry it neither re-apply nor renew it.
 * Schema negotiation (face-pages spec 8.1, UI API4): both requests carry ?schema=2, so an API4 platform delivers the
 * schema-2 face (pages + rules, run here) and its stored tag changes only on writes. An API3 platform ignores the
 * query (its proxy routes by path) and keeps delivering schema 1: the face layer migrates that to one Home page with
 * no rules, so the renderer degrades to today's single-page face. A preview is a one-page projection with rules
 * disabled. onGeneration(generation) reports display.generation after every poll (the motion latch resets on it).
 * onVoice({indicator, voice, present, started}) reports the voice fields of every good poll. interval may be a function (ms), read
 * before each wait: the kiosk polls faster while a voice state is open.
 * onClock({ok, clock, started}) reports display.clock (clock contract v1) of every good poll with the request's start
 * time (performance.now), and {ok:false} after a failed poll, so a countdown never outlives its feed unmarked.
 * onCapabilities({ok, challenge, assets, generation}) reports media-v1 display.capability_challenge and display.assets of
 * every good poll, and {ok:false} after a failed poll (the renderer then turns images off).
 * onSetup({ok, setup}) reports the new-owner setup guidance object of every poll (ok:true) and every failed poll
 * (ok:false, so the face drops a shown address instead of keeping a stale one).
 * onStage(stage) reports the feed's `stage` of every good poll, before the cards: {publisher, id, revision, seconds}
 * while an installed app's full-screen run is live, else null. Absent (an older OS) or malformed in any way -> null,
 * and null after a failed poll, so the stage layer never outlives its feed. */
export const DISPLAY_URL='/api/display?schema=2',FACE_URL='/api/face?schema=2';
const FACE_TAG=/^[rp][0-9]{1,12}$/,PREVIEW_CAP_MS=120000,SPENT_MAX=16;
const STAGE_PUBLISHER=/^app_[A-Za-z0-9_-]{1,60}$/,STAGE_ID=/^[A-Za-z0-9_-]{1,64}$/,STAGE_MAX_S=15;
/* Strict: a plain object with an app publisher, a card id, an integer revision >= 1 and 0 < seconds <= 15. */
export function parseStage(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const {publisher,id,revision,seconds}=value;
  if(typeof publisher!=='string'||!STAGE_PUBLISHER.test(publisher)||typeof id!=='string'||!STAGE_ID.test(id))return null;
  if(!Number.isSafeInteger(revision)||revision<1)return null;
  if(typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<=0||seconds>STAGE_MAX_S)return null;
  // Only the platform's own playing run may suppress its card. Never read this from card content.
  const result={publisher,id,revision,seconds};
  if(id==='playing'&&Object.prototype.hasOwnProperty.call(value,'without_card')&&value.without_card===true)result.without_card=true;
  return result;
}
export function createDisplayBridge({surface,fetchImpl=fetch,onSettings=()=>{},onStatus=()=>{},onFace=()=>{},onGeneration=()=>{},onVoice=()=>{},onSetup=()=>{},onClock=()=>{},onCapabilities=()=>{},onAck=()=>{},onStage=()=>{},interval=1000,
  now=()=>Date.now(),monotonic=()=>performance.now()}){
  let stopped=false,timer=null,busy=false,frame=null,controller=null,faceBusy=false,faceFailed=null,faceController=null;
  // shown: key of what onFace last applied (undefined before the first frame, null for DEFAULT-by-no-tag).
  // wanted: key the latest frame asked for. stored: last r-tag face {face, tag}. preview: {key, deadline, timer}.
  let shown,wanted=null,stored=null,preview=null;const spent=[];
  const keyOf=(generation,tag)=>JSON.stringify([generation,tag]);
  function endPreview(){if(preview){clearTimeout(preview.timer);preview=null;}}
  function restoreStored(){
    if(stored){shown=stored.key;onFace(stored.face,stored.tag);}else{shown=keyOf(null,'default');onFace(null,null);}
  }
  function expirePreview(){
    if(!preview||monotonic()<preview.deadline)return false;
    const key=preview.key;endPreview();spent.push(key);if(spent.length>SPENT_MAX)spent.shift();
    if(shown===key)restoreStored();
    return true;
  }
  function startPreview(key,ms){
    endPreview();const life=Math.min(PREVIEW_CAP_MS,Number.isFinite(ms)?Math.max(0,ms):PREVIEW_CAP_MS);
    preview={key,deadline:monotonic()+life,timer:null};
    const arm=()=>{if(!preview||preview.key!==key||stopped)return;if(!expirePreview())preview.timer=setTimeout(arm,Math.max(50,preview.deadline-monotonic()));};
    preview.timer=setTimeout(arm,life);
  }
  async function syncFace(tag,generation){
    expirePreview();
    if(typeof tag!=='string'||!FACE_TAG.test(tag)){wanted=null;if(shown!==null){endPreview();shown=null;onFace(null,null);}return;}
    const key=keyOf(generation,tag);wanted=key;
    if(key===shown||spent.includes(key))return;
    if(tag[0]==='r'&&stored?.key===key){shown=key;onFace(stored.face,stored.tag);return;}
    if(faceBusy||(faceFailed?.key===key&&now()-faceFailed.at<10000))return;
    faceBusy=true;faceController=new AbortController();const timeout=setTimeout(()=>faceController.abort(),2500);
    try{
      const response=await fetchImpl(FACE_URL,{cache:'no-store',credentials:'omit',signal:faceController.signal});
      if(!response.ok)throw Error('Face unavailable');
      const raw=await response.text();if(raw.length>65536||new TextEncoder().encode(raw).length>65536)throw Error('Face too large');
      const value=JSON.parse(raw);if(stopped)return;
      if(wanted!==key||spent.includes(key))return;                          // (generation, tag) changed in flight: discard
      if(value&&typeof value==='object'&&typeof value.tag==='string'&&value.tag!==tag)throw Error('Face tag moved on');
      const face=value&&typeof value==='object'?value.face:null;faceFailed=null;
      if(tag[0]==='r'){endPreview();stored={key,face,tag};shown=key;onFace(face,tag);return;}
      const ms=value&&typeof value==='object'&&typeof value.expires_in_ms==='number'?value.expires_in_ms:null;
      startPreview(key,ms===null?PREVIEW_CAP_MS:ms);
      if(expirePreview())return;                                             // already spent (expires_in_ms <= 0)
      shown=key;onFace(face,tag);
    }catch{faceFailed={key,at:now()};}
    finally{clearTimeout(timeout);faceBusy=false;}
  }
  async function poll(){
    if(stopped||busy)return;busy=true;controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),2500);
    expirePreview();const started=monotonic();
    try{
      const response=await fetchImpl(DISPLAY_URL,{headers:{'X-LumenOS-Layout':'regions-v2'},cache:'no-store',credentials:'omit',signal:controller.signal});
      if(!response.ok)throw Error('Display bridge unavailable');
      const raw=await response.text();if(raw.length>1048576)throw Error('Display feed too large');
      const value=JSON.parse(raw);if(stopped)return;
      // What /ack accepts beyond the four legacy keys: only a control that advertises ack.card takes the card receipt.
      try{onAck({card:value.ack?.card===true,epoch:value.ack?.epoch===true,stage:value.ack?.stage===true,
        paint_epoch:typeof value.display?.paint_epoch==='string'&&/^[0-9a-f]{32}$/.test(value.display.paint_epoch)?value.display.paint_epoch:null});}catch{}
      // Voice (contract section 3): indicator/voice ride the same feed. Delivered before the cards so a bad card
      // frame can never hold back the mic glyph. Top level, or inside display for a control that nests them.
      const nest=value.display&&typeof value.display==='object'?value.display:{};
      try{onVoice({indicator:value.indicator??nest.indicator??null,voice:value.voice??nest.voice??null,
        present:['indicator','voice'].some(k=>k in value||k in nest),started});}catch{}
      // Clock (clock contract v1): display.clock with the request start, before the cards for the same reason.
      try{onClock({ok:true,clock:nest.clock??value.clock,started});}catch{}
      try{onCapabilities({ok:true,challenge:nest.capability_challenge??value.capability_challenge,assets:nest.assets??value.assets,
        generation:typeof nest.generation==='string'||typeof nest.generation==='number'?String(nest.generation):null});}catch{}
      // Stage (full-screen app run): before the cards, so the card it names is never confirmed as a plain card first.
      const stage=parseStage(value.stage??nest.stage);
      try{onStage(stage);}catch{}
      const previous=frame;frame=value.display;
      try{surface.apply(value.display,{textScale:value.settings?.textScale??1,stage});}catch(error){frame=previous;throw error;}
      const generation=value.display?.generation;
      onSettings(value.settings,value.revision);onStatus('connected');
      try{onSetup({ok:true,setup:value.setup});}catch{}
      onGeneration(typeof generation==='string'||typeof generation==='number'?String(generation):null);syncFace(value.face_tag,typeof generation==='string'||typeof generation==='number'?String(generation):null);
    }catch{if(!stopped){onStatus('unavailable');try{onSetup({ok:false});}catch{}try{onClock({ok:false});}catch{}try{onCapabilities({ok:false});}catch{}try{onAck({card:false,epoch:false,stage:false,paint_epoch:null});}catch{}try{onStage(null);}catch{}}}
    finally{clearTimeout(timeout);busy=false;if(!stopped){expirePreview();timer=setTimeout(poll,typeof interval==='function'?interval():interval);}}
  }
  return {
    start(){if(stopped)return;poll();},
    async dismiss(publisher,id){
      const row=frame?.entries.find(x=>x.publisher===publisher&&x.message.id===id);if(!row)return;
      const pending=new AbortController();const timeout=setTimeout(()=>pending.abort(),2500);
      try{await fetchImpl('/api/display/dismiss',{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},body:JSON.stringify({publisher,id,revision:row.revision}),credentials:'omit',signal:pending.signal});}catch{}finally{clearTimeout(timeout);}
    },
    stop(){stopped=true;clearTimeout(timer);endPreview();controller?.abort();faceController?.abort();},
  };
}
