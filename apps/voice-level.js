/* Input-level meter for the voice modal. The feed carries one coalesced `voice.level` (0..1) per poll; the
 * daemon sends at most 10/s and control coalesces again. Here:
 *   - push(level) any number of times between frames: only the newest value counts (coalescing).
 *   - frame(t) consumes it: the newest sample enters the centre bar, older samples move outward, so the bars read
 *     as a short history rather than one number drawn seven times.
 *   - each bar eases toward its target (fast attack, slower release), quantized to 1/32, and frame() returns null
 *     when nothing visible changed, so the overlay writes the DOM at most once a frame and stops its loop at rest.
 * Pure apart from the timestamps it is given. */
export const BARS=7,FLOOR=0.125;   // 18/144: at rest each bar is a round dot
const ATTACK_MS=50,RELEASE_MS=220,QUANT=32;
// Centre-weighted: a single loud syllable reads as a peak, not a wall.
const WEIGHT=[0.55,0.75,0.9,1,0.9,0.75,0.55];
export function createLevelMeter({bars=BARS}={}){
  const history=new Array(Math.ceil(bars/2)).fill(0);
  let pending=null,value=new Array(bars).fill(FLOOR),last=null,lastT=null;
  const targets=()=>{const half=Math.floor(bars/2),out=[];
    for(let i=0;i<bars;i++){const age=Math.abs(i-half);out.push(Math.max(FLOOR,(history[age]??0)*(WEIGHT[i]??1)));}return out;};
  return {
    push(level){if(typeof level==='number'&&Number.isFinite(level))pending=Math.min(1,Math.max(0,level));},
    reset(){history.fill(0);pending=null;value=new Array(bars).fill(FLOOR);last=null;lastT=null;},
    // True when no sample is waiting and every bar sits on its target: the overlay may stop requesting frames.
    settled(){if(pending!==null)return false;const t=targets();return value.every((v,i)=>Math.abs(v-t[i])<1/QUANT/2);},
    frame(t){
      if(pending!==null){history.pop();history.unshift(pending);pending=null;}
      const dt=lastT===null?1000:Math.max(0,t-lastT);lastT=t;
      const goal=targets();
      value=value.map((v,i)=>{const g=goal[i],tau=g>v?ATTACK_MS:RELEASE_MS;return v+(g-v)*(1-Math.exp(-dt/tau));});
      const q=value.map(v=>Math.round(v*QUANT)/QUANT);
      if(last&&q.every((v,i)=>v===last[i]))return null;
      last=q;return q;
    },
  };
}
