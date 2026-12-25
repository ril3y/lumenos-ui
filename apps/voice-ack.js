/* Renderer ACK timing (contract section 3, as amended by section 7.1). Control grants a mic lease, and answers
 * `voice` with visible:true, only after the renderer says what it actually has on glass for the current
 * indicator/voice seq, per surface. So:
 *
 *   committed({indicator_seq, voice_seq, indicator, voice, active})   call right after the DOM for that state is
 *     committed. indicator/voice are the overlay's own per-surface verdicts:
 *       'shown'   the glyph of that seq's kind / the modal of that seq's state+text is drawn now
 *       'cleared' that seq has nothing to draw (kind null / idle or answered) and nothing is drawn
 *       'hidden'  anything else (stale feed, error hold expired, malformed input)
 *     -> wait two animation frames: the first rAF runs before the paint that carries the change, the second runs
 *        after that paint was produced. Only then is the state "drawn" and the ACK sent (immediately).
 *     -> a hidden document never runs rAF: after FALLBACK_MS the ACK goes out anyway with both surfaces 'hidden',
 *        so control learns the truth instead of timing out.
 *   heartbeat: the last drawn state is re-sent every ACTIVE_MS (1 s) while a glyph or modal is live, every IDLE_MS
 *     (5 s) otherwise. A commit that is still waiting for its paint never leaks into a heartbeat.
 *   visibility(): re-send now (a hidden->visible flip, the display falling asleep, or the reverse).
 *
 * Body: {indicator_seq, voice_seq, indicator, voice}. Unpainted, or isVisible()!==true at the moment of sending
 * (document hidden, layer gone, renderer knows the display is asleep): both surfaces go out as 'hidden'. Clock,
 * timers and frames are injected for tests (fake clock). send(body) is fire-and-forget. */
export const ACTIVE_MS=1000,IDLE_MS=5000,FALLBACK_MS=300;
export const SURFACE=Object.freeze(['shown','cleared','hidden']);
const surface=v=>SURFACE.includes(v)?v:'hidden';
export function createAckReporter({send,isVisible=()=>true,frame=cb=>requestAnimationFrame(cb),setTimer=setTimeout,clearTimer=clearTimeout}){
  let drawn=null,pending=null,token=0,beat=null,fallback=null,stopped=false;
  function emit(){
    if(stopped||!drawn)return;
    clearTimer(beat);
    // Control accepts integers only (0..2^53): with a seq unknown there is nothing true to confirm, so stay quiet.
    if(Number.isSafeInteger(drawn.indicator_seq)&&Number.isSafeInteger(drawn.voice_seq)){
      const seen=drawn.painted&&isVisible()===true;
      // A pending commit for the same seqs that takes a surface off glass caps it now: removing content never waits
      // for a paint to stop being confirmed (the error hold and the stale timer hide the modal in that commit).
      const same=pending&&pending.indicator_seq===drawn.indicator_seq&&pending.voice_seq===drawn.voice_seq;
      const cap=k=>!seen?'hidden':same&&drawn[k]==='shown'&&pending[k]!=='shown'?'hidden':drawn[k];
      send({indicator_seq:drawn.indicator_seq,voice_seq:drawn.voice_seq,indicator:cap('indicator'),voice:cap('voice')});
    }
    beat=setTimer(emit,drawn.active?ACTIVE_MS:IDLE_MS);
  }
  // The fallback lands painted=false; the double-rAF (even if it is late) upgrades to painted=true.
  function land(id,painted){
    if(id!==token||!pending||drawn?.id===id&&(drawn.painted||!painted))return;
    if(painted){clearTimer(fallback);fallback=null;}
    drawn={...pending,id,painted};emit();
  }
  function commit(state){
    if(stopped)return;
    const id=++token;
    pending={indicator_seq:state.indicator_seq??null,voice_seq:state.voice_seq??null,indicator:surface(state.indicator),voice:surface(state.voice),active:state.active===true};
    clearTimer(fallback);fallback=setTimer(()=>land(id,false),FALLBACK_MS);
    frame(()=>frame(()=>land(id,true)));
    if(drawn&&drawn.indicator_seq===pending.indicator_seq&&drawn.voice_seq===pending.voice_seq&&
       ['indicator','voice'].some(k=>drawn[k]==='shown'&&pending[k]!=='shown'))emit();
  }
  return {
    committed:commit,
    // Visibility flipped: re-confirm the paint (a hidden document drew nothing; a shown one must prove it again).
    visibility(){const s=pending||drawn;if(s)commit(s);},
    // What the last ACK said (tests and the debug overlay).
    last(){if(!drawn)return null;const {id,...rest}=drawn;return rest;},
    stop(){stopped=true;clearTimer(beat);clearTimer(fallback);},
  };
}
