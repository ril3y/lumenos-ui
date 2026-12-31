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
 *   heartbeat: the last drawn state is re-sent every ACTIVE_MS (1 s) while a glyph, modal or card is live, every IDLE_MS
 *     (5 s) otherwise. A commit that is still waiting for its paint never leaks into a heartbeat.
 *   visibility(): re-send now (a hidden->visible flip, the display falling asleep, or the reverse).
 *
 * card(value): the foreground card the display just placed ({publisher, id, revision, generation}) or null.
 *   It rides the same paint discipline: the ACK carries card {..., state:'shown'} only once the commit that
 *   placed it was painted and the page is visible; taking a card off glass is confirmed at once (no wait).
 *   Control lets an installed app play sound only while a fresh ACK shows its exact card revision and
 *   generation, so a card that is not provably on glass is simply left out of the body.
 *
 *   A card given with stage:true (the stage layer shows app content for exactly that card) carries card.stage:true
 *   while stageAccepted() is true; it is never set for an ordinary card.
 * Body: {indicator_seq, voice_seq, indicator, voice, card?}; card only while cardAccepted() is true. Unpainted, or isVisible()!==true at the moment of sending
 * (document hidden, layer gone, renderer knows the display is asleep): both surfaces go out as 'hidden'. Clock,
 * timers and frames are injected for tests (fake clock). send(body) is fire-and-forget. */
export const ACTIVE_MS=1000,IDLE_MS=5000,FALLBACK_MS=300;
export const SURFACE=Object.freeze(['shown','cleared','hidden']);
const surface=v=>SURFACE.includes(v)?v:'hidden';
const ID=/^[A-Za-z0-9_-]{1,64}$/,GENERATION=/^[0-9a-f]{32}$/;
const cardOf=v=>v&&ID.test(v.publisher)&&ID.test(v.id)&&Number.isSafeInteger(v.revision)&&v.revision>=1&&GENERATION.test(v.generation)
  ?{publisher:v.publisher,id:v.id,revision:v.revision,generation:v.generation,...(v.stage===true?{stage:true}:{})}:null;
const sameCard=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createAckReporter({send,isVisible=()=>true,cardVisible=()=>true,cardAccepted=()=>false,stageAccepted=()=>false,epochAccepted=()=>false,frame=cb=>requestAnimationFrame(cb),setTimer=setTimeout,clearTimer=clearTimeout}){
  let drawn=null,pending=null,token=0,beat=null,fallback=null,stopped=false,card=null,epoch=null;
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
      const body={indicator_seq:drawn.indicator_seq,voice_seq:drawn.voice_seq,indicator:cap('indicator'),voice:cap('voice')};
      // The card only when its own commit was painted and visible, and no newer commit is taking it away.
      // cardVisible() is the send-time check that nothing protected covers it (apps/card-gate.js).
      // cardAccepted(): control advertised the receipt (feed ack.card). An older control takes exactly the four
      // legacy keys and refuses anything else, so without it the body keeps the legacy shape.
      if(seen&&drawn.card&&cardAccepted()===true&&cardVisible()===true&&(!pending||sameCard(pending.card,drawn.card))){
        // card.stage: the full-screen stage layer for exactly this card is painted (apps/stage-card.js sets it). Sent
        // only to a control that advertises ack.stage; an older one refuses unknown card keys.
        const {stage,...identity}=drawn.card;body.card={...identity,state:'shown',...(stage===true&&stageAccepted()===true?{stage:true}:{})};
      }
      // The epoch is a fresh full-surface paint barrier, not the display-frame sequence.
      // A changed/withdrawn epoch is withheld immediately until its own double-rAF lands.
      // The current-epoch and pending-epoch checks intentionally overlap: neither a held epoch change
      // nor a stale pending snapshot can authorize restoration alone. The commit token also withholds
      // the epoch while any newer surface/seq commit awaits paint, even if its epoch is unchanged.
      if(seen&&epochAccepted()===true&&drawn.epoch&&drawn.epoch===epoch&&(!pending||pending.epoch===drawn.epoch&&drawn.id===token))body.epoch=drawn.epoch;
      send(body);
    }
    // A live card keeps the 1 s cadence: control trusts a card receipt for at most 2 s.
    beat=setTimer(emit,drawn.active||drawn.card||drawn.epoch&&epochAccepted()===true?ACTIVE_MS:IDLE_MS);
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
    pending={indicator_seq:state.indicator_seq??null,voice_seq:state.voice_seq??null,indicator:surface(state.indicator),voice:surface(state.voice),active:state.active===true,card,epoch};
    clearTimer(fallback);fallback=setTimer(()=>land(id,false),FALLBACK_MS);
    frame(()=>frame(()=>land(id,true)));
    if(drawn&&(drawn.indicator_seq===pending.indicator_seq&&drawn.voice_seq===pending.voice_seq&&
       ['indicator','voice'].some(k=>drawn[k]==='shown'&&pending[k]!=='shown')||drawn.card&&!sameCard(drawn.card,card)||drawn.epoch!==pending.epoch))emit();
  }
  return {
    committed:commit,
    card(value){
      const next=cardOf(value);if(sameCard(next,card))return;card=next;
      const base=pending||drawn;if(base)commit(base);  // before any voice state there are no seqs to send
    },
    epoch(value){
      const next=typeof value==='string'&&GENERATION.test(value)?value:null;
      if(next===epoch)return;epoch=next;
      const base=pending||drawn;if(base)commit(base);
    },
    // Visibility flipped: re-confirm the paint (a hidden document drew nothing; a shown one must prove it again).
    visibility(){const s=pending||drawn;if(s)commit(s);},
    // What the last ACK said (tests and the debug overlay).
    last(){if(!drawn)return null;const {id,...rest}=drawn;return rest;},
    stop(){stopped=true;clearTimer(beat);clearTimer(fallback);},
  };
}
