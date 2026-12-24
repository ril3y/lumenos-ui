/* Renderer ACK timing (contract section 3). Control grants a mic lease, and answers `voice` with visible:true,
 * only after the renderer says it actually drew the current indicator/voice seq. So:
 *
 *   committed({indicator_seq, voice_seq, active})   call right after the DOM for that state is committed.
 *     -> wait two animation frames: the first rAF runs before the paint that carries the change, the second runs
 *        after that paint was produced. Only then is the state "drawn" and the ACK sent (immediately).
 *     -> a hidden document never runs rAF: after FALLBACK_MS the ACK goes out anyway with visible=false, so control
 *        learns the truth instead of timing out.
 *   heartbeat: the last drawn state is re-sent every ACTIVE_MS (1 s) while a lease or voice state is active, every
 *     IDLE_MS (5 s) otherwise. A commit that is still waiting for its paint never leaks into a heartbeat: the
 *     heartbeat carries the last drawn seqs only.
 *   visibility(): re-send now (a hidden->visible flip, or the reverse).
 *
 * visible = !document.hidden && the overlay layer is rendered (isVisible()). Clock, timers and frames are injected
 * for tests (fake clock). send(body) is fire-and-forget; failures wait for the next heartbeat. */
export const ACTIVE_MS=1000,IDLE_MS=5000,FALLBACK_MS=300;
export function createAckReporter({send,isVisible=()=>true,frame=cb=>requestAnimationFrame(cb),setTimer=setTimeout,clearTimer=clearTimeout}){
  let drawn=null,pending=null,token=0,beat=null,fallback=null,stopped=false;
  function emit(){
    if(stopped||!drawn)return;
    clearTimer(beat);
    // Control accepts integers only (0..2^53): with a seq unknown there is nothing true to confirm, so stay quiet.
    if(Number.isSafeInteger(drawn.indicator_seq)&&Number.isSafeInteger(drawn.voice_seq))send({indicator_seq:drawn.indicator_seq,voice_seq:drawn.voice_seq,visible:drawn.painted&&isVisible()===true});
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
    const id=++token;pending={indicator_seq:state.indicator_seq??null,voice_seq:state.voice_seq??null,active:state.active===true};
    clearTimer(fallback);fallback=setTimer(()=>land(id,false),FALLBACK_MS);
    frame(()=>frame(()=>land(id,true)));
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
