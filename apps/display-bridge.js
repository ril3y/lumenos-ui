/* Fixed same-origin kiosk bridge. No LAN token/password is exposed to the face.
 * Face delivery (spec 6.6): /api/display carries face_tag ("r<revision>" or "p<preview>"). The bridge fetches
 * /api/face once at boot and whenever the tag changes: one request at a time, 2.5 s abort, 64 KiB (UTF-8 bytes) cap.
 * No tag (an older image) -> onFace(null): DEFAULT. A failed fetch keeps the last good face; retried after 10 s. */
const FACE_TAG=/^[rp][0-9]{1,12}$/;
export function createDisplayBridge({surface,fetchImpl=fetch,onSettings=()=>{},onStatus=()=>{},onFace=()=>{},interval=1000,now=()=>Date.now()}){
  let stopped=false,timer=null,busy=false,frame=null,controller=null,faceTag,faceBusy=false,faceFailed=null,faceController=null;
  async function syncFace(tag){
    if(typeof tag!=='string'||!FACE_TAG.test(tag)){if(faceTag!==null){faceTag=null;onFace(null,null);}return;}
    if(tag===faceTag||faceBusy||(faceFailed?.tag===tag&&now()-faceFailed.at<10000))return;
    faceBusy=true;faceController=new AbortController();const timeout=setTimeout(()=>faceController.abort(),2500);
    try{
      const response=await fetchImpl('/api/face',{cache:'no-store',credentials:'omit',signal:faceController.signal});
      if(!response.ok)throw Error('Face unavailable');
      const raw=await response.text();if(raw.length>65536||new TextEncoder().encode(raw).length>65536)throw Error('Face too large');
      const value=JSON.parse(raw);if(stopped)return;
      faceTag=tag;faceFailed=null;onFace(value&&typeof value==='object'?value.face:null,tag);
    }catch{faceFailed={tag,at:now()};}
    finally{clearTimeout(timeout);faceBusy=false;}
  }
  async function poll(){
    if(stopped||busy)return;busy=true;controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),2500);
    try{
      const response=await fetchImpl('/api/display',{headers:{'X-LumenOS-Layout':'regions-v2'},cache:'no-store',credentials:'omit',signal:controller.signal});
      if(!response.ok)throw Error('Display bridge unavailable');
      const raw=await response.text();if(raw.length>1048576)throw Error('Display feed too large');
      const value=JSON.parse(raw);if(stopped)return;
      const previous=frame;frame=value.display;
      try{surface.apply(value.display,{textScale:value.settings?.textScale??1});}catch(error){frame=previous;throw error;}
      onSettings(value.settings,value.revision);onStatus('connected');syncFace(value.face_tag);
    }catch{if(!stopped)onStatus('unavailable');}
    finally{clearTimeout(timeout);busy=false;if(!stopped)timer=setTimeout(poll,interval);}
  }
  return {
    start(){if(stopped)return;poll();},
    async dismiss(publisher,id){
      const row=frame?.entries.find(x=>x.publisher===publisher&&x.message.id===id);if(!row)return;
      const pending=new AbortController();const timeout=setTimeout(()=>pending.abort(),2500);
      try{await fetchImpl('/api/display/dismiss',{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},body:JSON.stringify({publisher,id,revision:row.revision}),credentials:'omit',signal:pending.signal});}catch{}finally{clearTimeout(timeout);}
    },
    stop(){stopped=true;clearTimeout(timer);controller?.abort();faceController?.abort();},
  };
}
