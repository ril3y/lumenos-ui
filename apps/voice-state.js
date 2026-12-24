/* Voice on the glass (contract: mirror-notes/voice-first-class-contract.md sections 1 and 3).
 * Pure: the feed's `indicator` and `voice` objects in, a view model out. No DOM, no clock of its own.
 *
 * indicator {kind:"mic-listening"|"mic-recording"|null, seq}   -> the persistent mic glyph
 * voice {state, request_id, text, level, seq} | null              -> the voice modal in the middle field
 *
 * Anything malformed normalizes to "nothing to draw" for the modal. For the glyph a malformed kind is NOT
 * silently dropped when the last good indicator was on: that decision belongs to the overlay (privacy errs
 * on showing the glyph), so normalizeIndicator reports `valid:false` and leaves the choice to the caller. */
export const INDICATOR_KINDS=Object.freeze(['mic-listening','mic-recording']);
export const VOICE_STATES=Object.freeze(['wake','listening','thinking','answered','error','idle']);
export const ERROR_HOLD_MS=4000;          // section 1: error / not understood shows for 4 s then closes
export const SPEECH_LEVEL=0.12;           // input level that counts as "speech started" (hides "Say your request")
export const DEFAULT_AGENT='Hermes';
export const DEFAULT_PHRASE='Hey Lumen';
export const DEFAULT_ERROR="Didn't catch that";
const seqOf=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,max):'';

export function normalizeIndicator(raw){
  if(raw===null||raw===undefined)return {kind:null,seq:null,valid:true};
  if(typeof raw!=='object'||Array.isArray(raw))return {kind:null,seq:null,valid:false};
  const kind=raw.kind===null||raw.kind===undefined?null:INDICATOR_KINDS.includes(raw.kind)?raw.kind:undefined;
  const label=clean(raw.label,24)||null;   // optional, not in the contract: the wake phrase shown beside the glyph
  return kind===undefined?{kind:null,seq:seqOf(raw.seq),valid:false}:{kind,seq:seqOf(raw.seq),label,valid:true};
}

export function normalizeVoice(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!VOICE_STATES.includes(raw.state))
    return raw&&typeof raw==='object'&&!Array.isArray(raw)&&raw.state==='sending'?normalizeVoice({...raw,state:'thinking'}):null;
  const level=typeof raw.level==='number'&&Number.isFinite(raw.level)?Math.min(1,Math.max(0,raw.level)):null;
  const request_id=typeof raw.request_id==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(raw.request_id)?raw.request_id:null;
  return {state:raw.state,request_id,text:clean(raw.text,200),level,seq:seqOf(raw.seq),
    agent:clean(raw.agent,32)||null};   // optional `agent` (not in the contract): who is thinking
}

/* The modal's view model.
 *   context.speechHeard  true once this request's level crossed SPEECH_LEVEL
 *   context.errorAgeMs   ms since this error was first drawn (null if not yet drawn)
 *   context.stale        true when the feed has not answered for a while (control's ttl dead-man is out of reach)
 * Returns {open:false} or {open:true, mode, title, hint, transcript, meter, dots, key}. `key` changes only when
 * the drawn content changes, so the overlay can skip DOM writes (level moves the meter, never the key). */
export function voiceView(voice,{speechHeard=false,errorAgeMs=null,stale=false,phrase=DEFAULT_PHRASE}={}){
  if(!voice||stale)return {open:false};
  const agent=voice.agent||DEFAULT_AGENT;
  switch(voice.state){
    case 'wake':case 'listening':{
      const hint=speechHeard?'':'Say your request';
      return {open:true,mode:'listening',title:'Listening…',hint,transcript:'',meter:true,dots:false,key:'listening|'+hint};
    }
    case 'thinking':
      return {open:true,mode:'thinking',title:agent+' is thinking',hint:'',transcript:voice.text,meter:false,dots:true,
        key:'thinking|'+agent+'|'+voice.text};
    case 'error':{
      if(errorAgeMs!==null&&errorAgeMs>=ERROR_HOLD_MS)return {open:false};
      const title=voice.text||DEFAULT_ERROR;
      return {open:true,mode:'error',title,hint:`Say “${phrase}” to try again`,transcript:'',meter:false,dots:false,key:'error|'+title};
    }
    default:return {open:false};   // answered: the answer is a normal agent card; idle: nothing
  }
}

/* Mic glyph view. A malformed indicator keeps whatever was last valid (never hide a live mic on a parse slip). */
export function glyphView(indicator,last={kind:null}){
  const ind=indicator.valid?indicator:last;
  if(ind.kind==='mic-recording')return {shown:true,kind:'mic-recording',label:'Listening'};
  if(ind.kind==='mic-listening')return {shown:true,kind:'mic-listening',label:ind.label||DEFAULT_PHRASE};
  return {shown:false,kind:null,label:''};
}
