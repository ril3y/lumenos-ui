/* Presence tri-state and container visibility (spec 5). Pure. Only scalars already in state.json are read:
 * presenceStatus, presenceAge and the record's freshness/source (sensorSnapshot). Absent is never faked:
 * a stale record, sensors off, the simulator or a null age is "unknown". */
export function presenceSignal(sensors,holdS){
  if(!sensors||sensors.status!=='fresh-bridge'||sensors.presenceStatus!=='fresh'||!Number.isFinite(sensors.presenceAge))return 'unknown';
  return sensors.presenceAge<=holdS?'present':'absent';
}
/** shown = awake && !quiet && !stage && !yielded && (always || present || (unknown && onUnknown show)) */
export function boxShown(visibility,{awake=true,quiet=false,stage=false,yielded=false,signal='unknown'}={}){
  return awake&&!quiet&&!stage&&!yielded&&(visibility.when==='always'||signal==='present'||(signal==='unknown'&&visibility.onUnknown==='show'));
}
/** The --fade-ms for a change of shown state: fade in when showing, fade out when hiding. */
export const fadeMs=(visibility,shown)=>(shown?visibility.fadeInMs:visibility.fadeOutMs)+'ms';
