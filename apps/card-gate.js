/* Card receipt gate. An installed app plays sound only while control holds a fresh renderer ACK that its card
 * is on glass. A protected surface (the ringing clock alert, the voice modal) can open over that card, and
 * while it is open the card is not what the room sees. The gate feeds the ACK reporter:
 *   set(card)   the foreground card the display placed, or null
 *   sync()      a protected surface opened or closed: re-evaluate now
 * While isProtected() is true the reporter is told there is no card, which drops the receipt from the very
 * next ACK. Once the surface retires the card is handed back as a new commit, so it is confirmed again only
 * after a fresh paint. observe(sync) wires change notifications (a MutationObserver in the kiosk). */
export const PROTECTED_SELECTOR='#clockLayer .clock-ring:not([hidden]), #voiceLayer .voice-modal:not([hidden])';
export function createCardGate({reporter,isProtected,observe=()=>{}}){
  let card=null;
  const sync=()=>reporter.card(card&&isProtected()!==true?card:null);
  observe(sync);
  return {set(value){card=value||null;sync();},sync};
}
