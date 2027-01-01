/* Stage layer: an installed app's admitted clip, full screen, for one owner-started run (browser stage).
 *
 * The layer never starts anything. It reacts to the display feed (apps/stage-card.js hands it a run while the
 * feed's `stage` names the foreground card) and to the media status the OS reports. The two URLs are fixed and
 * same-origin, carry no id and no query, and serve bytes only while that run is live. A fresh element is made
 * for every run, so nothing of an earlier run can be shown again.
 *
 *   idle -> loading -> ready -> playing -> done
 *
 *   loading  <video muted playsinline preload=auto> loads CLIP_URL inside the layer while the layer stays hidden (the text card is
 *            what the room sees unless the owner waived it). `loadeddata` with a picture reveals the paused first frame; two animation frames
 *            later it is painted: ready.
 *            Poster mode (automatic): a video `error`, a clip without a picture, or no `loadeddata` inside LOAD_MS
 *            loads POSTER_URL instead; painted the same way -> ready. No poster inside LOAD_MS -> onFail, nothing
 *            was ever shown, and no receipt goes out, so the OS starts no sound.
 *            Before ready the media status is read once: an app run playing then is an earlier run (foreign).
 *            A run that has not reached ready READY_CAP_MS after show() fails, whatever it was waiting for.
 *   ready    onReady(key): only now may the card receipt be sent. The media status is polled every POLL_MS.
 *   playing  status reports an app run that is not the foreign one playing (this run's): video.play(), or the poster's CSS animation (push-in, a hard
 *            flash and zoom at POSTER_HIT of the run, fade). A rejected play() falls back to the poster.
 *   done     the layer is hidden, its elements removed and their sources dropped. Reasons: clear() (the feed's
 *            stage went away or the feed failed), this run's id left playing, the run's own timer (seconds + TAIL_MS
 *            after ready), a video `error` once shown, or `stalled`/`waiting` for STALL_MS while playing. The last
 *            two also call onFail, and every teardown calls onDone, so the receipt is withdrawn with the picture.
 *
 * A platform strip ("<App> · Stop from the Apps page") stays for the run unless the owner approved stage-without-card. It sits in the top
 * margin: the bottom safe margin (canvas y 1860-1920, apps/voice.css and apps/clock.css) belongs to the mic and
 * next-alarm glyphs, which draw above this layer.
 * fetchStatus() resolves the media status object, or null / rejects when it is unknown. Frames and timers are
 * injected for tests. */
export const CLIP_URL='/api/stage/clip',POSTER_URL='/api/stage/poster';
export const LOAD_MS=1500,READY_CAP_MS=LOAD_MS*2+1000,TAIL_MS=1500,STALL_MS=1000,POLL_MS=100,STATUS_GRACE_MS=1000,MAX_SECONDS=15;
export const STOP_HINT='Stop from the Apps page';
const APP_RUN=/^app-[0-9a-f]{32}$/;
/* The request id of the app run that is playing, false when the status says none is, null when it is unknown
 * (no answer, not an object). */
export function appPlaying(status){
  if(!status||typeof status!=='object'||Array.isArray(status)||typeof status.state!=='string')return null;
  return status.state==='playing'&&typeof status.request_id==='string'&&APP_RUN.test(status.request_id)?status.request_id:false;
}
export const stripText=name=>typeof name==='string'&&name.trim()?name.trim()+' · '+STOP_HINT:STOP_HINT;
export function createStage({host,fetchStatus,onReady=()=>{},onFail=()=>{},onDone=()=>{},frame=cb=>requestAnimationFrame(cb),
  setTimer=setTimeout,clearTimer=clearTimeout,now=()=>performance.now()}){
  const doc=host.ownerDocument;
  let run=null,state='idle',lastKey=null;
  const live=r=>run===r;
  const painted=(r,then)=>frame(()=>frame(()=>{if(live(r))then();}));
  function dropVideo(r){
    const video=r.video;if(!video)return;r.video=null;
    try{video.pause();}catch{}
    video.removeAttribute('src');try{video.load();}catch{}
    video.remove();
  }
  function dropImage(r){const image=r.image;if(!image)return;r.image=null;image.removeAttribute('src');image.remove();}
  function end(reason,failed=false){
    const r=run;if(!r)return;run=null;state='done';
    for(const k of ['load','stall','own','poll','cap'])clearTimer(r[k]);
    dropVideo(r);dropImage(r);host.replaceChildren();host.hidden=true;
    host.removeAttribute('data-mode');host.removeAttribute('data-run');host.style.removeProperty('--stage-seconds');
    if(failed)try{onFail(r.key,reason);}catch{}
    try{onDone(r.key,reason);}catch{}
  }
  function reveal(r,mode){
    host.style.setProperty('--stage-seconds',r.seconds+'s');host.setAttribute('data-mode',mode);host.hidden=false;
  }
  /* A run's sound cannot start before its receipt, so an app run that is playing now is an earlier one: its id
   * is remembered as foreign and never counts as this run's. No receipt until the status has answered. */
  async function settle(r){
    if(!live(r)||state!=='loading'||host.hidden||!(r.mode==='video'?r.clipUp:r.posterUp))return;
    let playing=null;
    try{playing=appPlaying(await fetchStatus());}catch{}
    if(!live(r)||state!=='loading')return;
    // The picture that was painted may be gone by now (a video error while the status was out hides the layer
    // for the poster): no receipt without it. The poster's own paint calls settle again.
    if(host.hidden||!(r.mode==='video'?r.clipUp:r.posterUp))return;
    if(playing===null){clearTimer(r.poll);r.poll=setTimer(()=>settle(r),POLL_MS);return;}
    r.foreign=playing||null;ready(r);
  }
  function ready(r){
    clearTimer(r.cap);state='ready';r.own=setTimer(()=>{if(live(r))end('timer');},r.seconds*1000+TAIL_MS);
    r.poll=setTimer(()=>tick(r),POLL_MS);
    try{onReady(r.key);}catch{}
  }
  function play(r){
    state='playing';
    if(r.mode==='poster'){if(r.posterUp)host.setAttribute('data-run','');return;}
    const video=r.video;let started;
    try{started=video.play();}catch(error){started=Promise.reject(error);}
    Promise.resolve(started).catch(()=>{if(live(r)&&r.video===video)poster(r,'play-rejected');});
  }
  async function tick(r){
    if(!live(r))return;
    let playing=null;
    try{playing=appPlaying(await fetchStatus());}catch{}
    if(!live(r))return;
    if(playing!==null)r.unknownSince=null;
    if(state==='ready'){if(playing&&playing!==r.foreign){r.ownId=playing;play(r);}}
    else if(playing===null){r.unknownSince??=now();if(now()-r.unknownSince>=STATUS_GRACE_MS)return end('status-lost');}
    else if(playing!==r.ownId)return end('status');
    r.poll=setTimer(()=>tick(r),POLL_MS);
  }
  /* Poster mode. Before anything was shown the video goes at once; after that the last frame stays until the
   * poster is ready to take its place. */
  function poster(r,reason){
    if(r.mode==='poster')return;r.mode='poster';r.fallback=reason;
    clearTimer(r.load);clearTimer(r.stall);r.stall=null;
    const image=r.image=doc.createElement('img');image.className='stage-poster';image.alt='';image.decoding='sync';
    const place=()=>{dropVideo(r);host.replaceChildren(image,r.flash,...r.labels);};
    if(state==='loading'){r.clipUp=false;host.hidden=true;host.removeAttribute('data-mode');place();}
    image.addEventListener('load',()=>{
      if(!live(r)||r.image!==image||r.posterUp)return;
      if(!(image.naturalWidth>0))return end('poster-invalid',true);
      clearTimer(r.load);if(image.parentNode!==host)place();r.posterUp=true;reveal(r,'poster');
      if(state==='playing')host.setAttribute('data-run','');
      painted(r,()=>{if(state==='loading')settle(r);});
    });
    image.addEventListener('error',()=>{if(live(r)&&r.image===image&&!r.posterUp)end('poster-error',true);});
    r.load=setTimer(()=>{if(live(r)&&!r.posterUp)end('poster-timeout',true);},LOAD_MS);
    image.src=POSTER_URL;
  }
  function video(r){
    const node=r.video=doc.createElement('video');node.className='stage-clip';
    node.muted=true;node.defaultMuted=true;node.playsInline=true;node.preload='auto';
    for(const name of ['muted','playsinline'])node.setAttribute(name,'');
    const mine=()=>live(r)&&r.video===node&&r.mode==='video';
    node.addEventListener('loadeddata',()=>{
      if(!mine()||state!=='loading'||r.clipUp)return;
      if(!(node.videoWidth>0))return poster(r,'no-picture');
      clearTimer(r.load);r.clipUp=true;reveal(r,'video');
      painted(r,()=>{if(mine()&&state==='loading')settle(r);});
    });
    node.addEventListener('error',()=>{
      if(!mine())return;
      if(state==='loading')poster(r,'video-error');else end('video-error',true);
    });
    const stall=()=>{if(mine()&&state==='playing'&&!node.ended&&!r.stall)r.stall=setTimer(()=>{if(mine())end('stalled',true);},STALL_MS);};
    const moving=()=>{if(live(r)){clearTimer(r.stall);r.stall=null;}};
    for(const name of ['stalled','waiting'])node.addEventListener(name,stall);
    for(const name of ['playing','timeupdate'])node.addEventListener(name,moving);
    r.load=setTimer(()=>{if(mine()&&state==='loading'&&!r.clipUp)poster(r,'video-timeout');},LOAD_MS);
    host.replaceChildren(node,...r.labels);node.src=CLIP_URL;
  }
  return {
    /* Start the run `key` ({key, seconds, name}). false: a run is live, the key was already used, or bad input. */
    show(value){
      const {key,seconds,name}=value||{};
      if(run||typeof key!=='string'||!key||key===lastKey||!(typeof seconds==='number'&&seconds>0&&seconds<=MAX_SECONDS))return false;
      lastKey=key;state='loading';host.hidden=true;host.replaceChildren();
      const labels=[];
      if(value.withoutCard!==true){
        const strip=doc.createElement('p');strip.className='stage-strip';strip.textContent=stripText(name);labels.push(strip);
      }
      const flash=doc.createElement('div');flash.className='stage-flash';
      const r=run={key,seconds,mode:'video',labels,flash,video:null,image:null,clipUp:false,posterUp:false,unknownSince:null,foreign:null,ownId:null,fallback:null};
      r.cap=setTimer(()=>{if(live(r)&&state==='loading')end('ready-timeout',true);},READY_CAP_MS);
      video(r);return true;
    },
    clear(reason='cleared'){end(reason);},
    state:()=>state,
    key:()=>run?run.key:null,
    mode:()=>run?run.mode:null,
  };
}
