/* Cycle state machine for one `mode: cycle` container (spec 6.3). Pure; driven by the 1 s tick.
 * state {index, since, paused}: index is the shown app (-1 = nothing has data), since is when it was shown.
 * available[i] says whether app i has data now (brief text, live conditions, tides). paused is
 * false, 'hold' (Stage, yielded: resume where it was with a fresh dwell) or 'sleep' (asleep or quiet:
 * restart at the first app on wake). */
export const initialCycle=()=>({index:-1,since:null,paused:false});
const nextFrom=(start,available)=>{const n=available.length;for(let k=0;k<n;k++){const i=(start+k)%n;if(available[i])return i;}return -1;};
export function step(state,now,available,paused,dwellS){
  if(paused)return state.paused===paused||state.paused==='sleep'?state:{...state,paused};
  if(state.paused==='sleep'||state.since===null){const index=nextFrom(0,available);return {index,since:now,paused:false};}
  if(state.paused==='hold')state={...state,since:now,paused:false};
  if(state.index<0||!available[state.index]){const index=nextFrom(Math.max(0,state.index),available);
    return index===state.index?state:{index,since:now,paused:false};}
  if(now-state.since>=dwellS*1000){const index=nextFrom(state.index+1,available);return {index,since:now,paused:false};}
  return state;
}
