/* Volatile renderer lifecycle. Publisher identity comes from the authenticated
 * image bridge, never an agent body. This module is NOT an authorization server.
 */
import {normalizeDisplay,DisplayError} from './display-schema.js';
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value);
const need=(ok,why)=>{if(!ok)throw new DisplayError(why);};
export function createDisplayQueue({clock=()=>performance.now()}={}) {
  let entries=new Map(),order=0,generation=null,seq=-1,seen=new Map();
  const retired=new Set();
  const key=(publisher,id)=>publisher+'/'+id;
  const prune=()=>{const now=clock();for(const [k,v]of entries)if(v.expires<=now)entries.delete(k);};
  const snapshot=()=>{prune();return [...entries.values()].sort((a,b)=>
    Number(b.message.priority==='attention')-Number(a.message.priority==='attention')||a.order-b.order)
    .map(v=>({...v,remaining_ms:Math.max(0,v.expires-clock())}));};
  const put=(publisher,raw,{revision=0,remaining_ms=null,fromFeed=false}={})=>{
    need(validId(publisher),'publisher invalid');const message=normalizeDisplay(raw),k=key(publisher,message.id),old=entries.get(k);
    need(fromFeed||!old||message.replace,'message exists');
    need(old||entries.size<16,'display limit');
    need(old||[...entries.values()].filter(v=>v.publisher===publisher).length<8,'publisher limit');
    const ttl=remaining_ms===null?message.ttl_s*1000:remaining_ms;
    need(Number.isFinite(ttl)&&ttl>0&&ttl<=message.ttl_s*1000,'remaining TTL invalid');
    entries.delete(k);
    if(message.placement!=='toast'){
      for(const [id,row]of entries)if(row.message.placement!=='toast')entries.delete(id);
    }else{
      const toasts=[...entries.values()].filter(r=>r.message.placement==='toast').sort((a,b)=>a.order-b.order);
      while(toasts.length>=3)entries.delete(toasts.shift().key);
    }
    entries.set(k,{key:k,publisher,message,revision,expires:clock()+ttl,order:++order});
    return k;
  };
  const dismiss=(publisher,id)=>{
    const k=key(publisher,id),known=seen.get(k);if(known)seen.set(k,{...known,dismissed:true});
    return entries.delete(k);
  };
  return {
    show(publisher,message){prune();return put(publisher,message);},snapshot,
    // The control frame generation the entries came from (random per control process), or null.
    generation:()=>generation,
    clear:dismiss,dismiss, // Owner can always dismiss.
    clearAll(){for(const row of entries.values())dismiss(row.publisher,row.message.id);entries.clear();},
    apply(frame){
      need(frame&&frame.schema===1&&validId(frame.generation)&&Number.isSafeInteger(frame.seq)&&frame.seq>=0&&
        Array.isArray(frame.entries)&&frame.entries.length<=16,'display frame invalid');
      need(!retired.has(frame.generation),'retired display generation');
      if(generation===frame.generation){need(frame.seq>=seq,'stale display frame');if(frame.seq===seq){prune();return;}}
      const previous=entries;const previousOrder=order;
      const next=new Map(),metadata=generation===frame.generation?new Map(seen):new Map();
      try{
        for(const row of frame.entries){
          need(row&&Number.isSafeInteger(row.revision)&&row.revision>=1,'display revision invalid');
          const message=normalizeDisplay(row.message),k=key(row.publisher,message.id);
          need(!next.has(k),'duplicate display id');
          const old=generation===frame.generation?previous.get(k):null;
          const prior=metadata.get(k);
          need(!prior||row.revision>=prior.revision,'stale message revision');
          if(prior&&row.revision===prior.revision&&(prior.dismissed||prior.expires<=clock()))continue;
          entries=next;
          put(row.publisher,message,{revision:row.revision,remaining_ms:row.remaining_ms,fromFeed:true});
          if(prior&&row.revision===prior.revision){
            if(old)need(JSON.stringify(old.message)===JSON.stringify(next.get(k).message),'same revision changed content');
            next.get(k).expires=Math.min(next.get(k).expires,prior.expires);
            if(old)next.get(k).order=old.order;
            if(prior.dismissed||next.get(k).expires<=clock()){next.delete(k);continue;}
          }
          metadata.set(k,{revision:row.revision,expires:next.get(k).expires,dismissed:false});
        }
      }catch(e){entries=previous;order=previousOrder;throw e;}
      for(const [k,v]of metadata)if(!next.has(k))metadata.set(k,{...v,dismissed:true});
      while(metadata.size>512)metadata.delete(metadata.keys().next().value);
      if(generation&&generation!==frame.generation)retired.add(generation);
      while(retired.size>32)retired.delete(retired.values().next().value);
      entries=next;seen=metadata;generation=frame.generation;seq=frame.seq;prune();
    },
  };
}
