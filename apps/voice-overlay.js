/* Voice overlay: the platform-drawn mic glyph and the voice modal (contract sections 1 and 3).
 *
 * The layer sits outside .screen, above every agent card, toast and the Stage bar (z-index 1000), so nothing an
 * agent shows can cover it, the sleep fade of .screen does not hide it, and it has no close control. It draws
 * only from the control feed (indicator, voice) and reports what it drew through the ACK reporter.
 *
 *   apply({indicator, voice, present, started})   every good feed reply (present=false: the image has no voice
 *                               fields; started: monotonic request start, older replies are dropped)
 *   activity()                  'listening' | 'thinking' | 'armed' | null  (the bridge polls faster while active)
 *   surfaces()                  {indicator, voice}: 'shown' | 'cleared' | 'hidden', what the last render committed
 *
 * Paint discipline (GC520 zero-copy video shares the compositor): no element is animated while the layer is idle.
 * The meter runs a rAF loop only while samples are moving and stops at rest; the dots animate only while the
 * thinking modal is open; everything is transform/opacity on one layer. */
import {el} from './components.js';
import {normalizeIndicator,normalizeVoice,voiceView,glyphView,SPEECH_LEVEL,ERROR_HOLD_MS} from './voice-state.js';
import {createLevelMeter,BARS} from './voice-level.js';
export const STALE_MS=10000;   // no feed for this long: close the modal (control's ttl dead-man is out of reach)
export const EXIT_MS=240;
const SVG='http://www.w3.org/2000/svg';
const LIVE=Object.freeze(['wake','listening','thinking','error']);   // states that need the modal on glass
function micIcon(doc){
  const svg=doc.createElementNS(SVG,'svg');
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
  for(const [tag,attrs] of [['rect',{x:'9',y:'3',width:'6',height:'11',rx:'3',class:'voice-mic-body'}],['path',{d:'M5.5 11a6.5 6.5 0 0 0 13 0'}],['path',{d:'M12 17.5V21'}]]){
    const n=doc.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);svg.append(n);
  }
  return svg;
}
export function createVoiceOverlay({host,reporter=null,now=()=>performance.now(),frame=cb=>requestAnimationFrame(cb),
  setTimer=setTimeout,clearTimer=clearTimeout,reducedMotion=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true}){
  const doc=host.ownerDocument;
  const glyphLabel=el('span',{class:'voice-glyph-label'});
  const glyph=el('div',{class:'voice-glyph',role:'img',hidden:true},[micIcon(doc),glyphLabel]);
  const bars=Array.from({length:BARS},()=>el('i'));
  const meter=el('div',{class:'voice-meter','aria-hidden':'true'},bars);
  const dots=el('div',{class:'voice-dots','aria-hidden':'true'},[el('i'),el('i'),el('i')]);
  const title=el('p',{class:'voice-title'}),hint=el('p',{class:'voice-hint'});
  const said=el('span',{class:'voice-said'},'You said: '),quote=el('span',{class:'voice-quote'});
  const transcript=el('p',{class:'voice-transcript'},[said,quote]);
  const body=el('div',{class:'voice-body'},[meter,dots,title,transcript,hint]);
  const modal=el('section',{class:'voice-modal',role:'status','aria-live':'polite',hidden:true},[body]);
  const canvas=el('div',{class:'voice-canvas'},[modal,glyph]);
  host.classList.add('voice-layer');host.replaceChildren(canvas);
  const level=createLevelMeter();
  let indicator={kind:null,seq:null,valid:true},lastGood={kind:null},voice=null,lastFeed=now();
  let shownKey=null,glyphKey=null,speech={id:null,heard:false},error={key:null,since:null},exitTimer=null,holdTimer=null,staleTimer=null;
  let looping=false,acked=null,disposed=false,present=false,newest=-Infinity,last={indicator:'hidden',voice:'hidden'};
  function requestKey(v){return (v.request_id??'')+'|'+(v.seq??'');}
  function loop(t){
    if(disposed||!looping)return;
    const q=level.frame(t);if(q)q.forEach((v,i)=>{bars[i].style.transform=`scaleY(${v})`;});
    if(level.settled()&&!q){looping=false;return;}
    frame(loop);
  }
  function startLoop(){if(!looping){looping=true;frame(loop);}}
  function render(){
    if(disposed)return;
    const t=now(),stale=t-lastFeed>STALE_MS;
    // speech: hide "Say your request" once this request's level crosses SPEECH_LEVEL
    const rid=voice?.request_id??null;
    if(rid!==speech.id)speech={id:rid,heard:false};
    if(voice&&(voice.state==='listening'||voice.state==='wake')&&voice.level!==null&&voice.level>=SPEECH_LEVEL)speech.heard=true;
    // error: 4 s from the first frame it is drawn for this request/seq
    const ekey=voice?.state==='error'?requestKey(voice):null;
    if(ekey!==error.key)error={key:ekey,since:ekey?t:null};
    const view=voiceView(voice,{speechHeard:speech.heard,errorAgeMs:error.since===null?null:t-error.since,stale});
    clearTimer(holdTimer);holdTimer=null;
    if(view.open&&view.mode==='error')holdTimer=setTimer(render,Math.max(0,ERROR_HOLD_MS-(t-error.since))+5);
    // glyph
    if(indicator.valid)lastGood=indicator;
    const g=glyphView(indicator,lastGood),gk=g.shown?g.kind+'|'+g.label:null;
    if(gk!==glyphKey){
      glyphKey=gk;glyph.hidden=!g.shown;
      if(g.shown){glyph.dataset.kind=g.kind;glyphLabel.textContent=g.label;glyph.setAttribute('aria-label',g.kind==='mic-recording'?'Microphone recording':'Microphone ready: '+g.label);}
    }
    // modal
    if(view.open){
      clearTimer(exitTimer);exitTimer=null;
      if(modal.hidden||modal.dataset.leaving){delete modal.dataset.leaving;modal.hidden=false;modal.dataset.enter='1';level.reset();bars.forEach(b=>{b.style.transform='';});}
      if(view.key!==shownKey){
        const swap=shownKey!==null&&modal.dataset.mode&&modal.dataset.mode!==view.mode;
        shownKey=view.key;modal.dataset.mode=view.mode;
        title.textContent=view.title;hint.textContent=view.hint;hint.hidden=!view.hint;
        quote.textContent=view.transcript?'“'+view.transcript+'”':'';transcript.hidden=!view.transcript;
        meter.hidden=!view.meter;dots.hidden=!view.dots;
        if(swap){body.classList.remove('voice-swap');void body.offsetWidth;body.classList.add('voice-swap');}
      }
      if(view.meter){if(voice.level!==null)level.push(voice.level);startLoop();}else looping=false;
    }else if(!modal.hidden&&!modal.dataset.leaving){
      shownKey=null;looping=false;modal.dataset.leaving='1';delete modal.dataset.enter;
      const done=()=>{exitTimer=null;if(modal.dataset.leaving){delete modal.dataset.leaving;modal.hidden=true;}};
      const ms=reducedMotion()?0:EXIT_MS;if(ms)exitTimer=setTimer(done,ms);else done();
    }
    // ACK (contract 7.1): per-surface truth for exactly the seqs the feed named, never "the host is connected".
    // A stale feed or a malformed object is 'hidden' (we cannot vouch for the current state); the error hold expiring
    // turns the still-current error seq into 'hidden', and that re-commits below.
    const indicatorStatus=stale||!indicator.valid?'hidden':indicator.kind
      ?(g.shown&&g.kind===indicator.kind&&!glyph.hidden?'shown':'hidden')
      :(glyph.hidden?'cleared':'hidden');
    const modalOpen=!modal.hidden&&!modal.dataset.leaving;
    const voiceStatus=stale||!voice?'hidden':LIVE.includes(voice.state)
      ?(view.open&&modalOpen&&modal.dataset.mode===view.mode?'shown':'hidden')
      :(!view.open&&!modalOpen?'cleared':'hidden');
    // control always sends a voice object (state idle when nothing is on): only a live state counts as active
    const state={indicator_seq:indicator.seq,voice_seq:voice?.seq??null,indicator:indicatorStatus,voice:voiceStatus,
      active:g.shown||view.open||!!voice&&LIVE.includes(voice.state)};
    last={indicator:indicatorStatus,voice:voiceStatus};
    const ak=JSON.stringify([state,gk,view.open?view.key:null]);
    if(reporter&&present&&ak!==acked){acked=ak;reporter.committed(state);}
  }
  return {
    apply(feed){
      if(disposed)return;
      // Two feeds carry these fields (the full display poll and the light indicator poll): a reply to a request
      // that started before the one already applied is older news, whatever its seq says (seqs restart per daemon).
      if(typeof feed?.started==='number'){if(feed.started<newest)return;newest=feed.started;}
      lastFeed=now();present=feed?.present!==false; // an older image (no voice fields) gets no ACK traffic
      indicator=normalizeIndicator(feed?.indicator);voice=normalizeVoice(feed?.voice);
      clearTimer(staleTimer);staleTimer=setTimer(render,STALE_MS+5);
      render();
    },
    activity(){
      if(!modal.hidden&&!modal.dataset.leaving)return modal.dataset.mode==='listening'?'listening':'thinking';
      return glyphKey?'armed':null;
    },
    render,
    // What the overlay would ACK now, per surface (tests, debug).
    surfaces(){return {...last};},
    dispose(){disposed=true;looping=false;clearTimer(exitTimer);clearTimer(holdTimer);clearTimer(staleTimer);reporter?.stop();host.replaceChildren();},
  };
}
