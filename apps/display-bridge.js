/* Fixed same-origin kiosk bridge. No LAN token/password is exposed to the face. */
export function createDisplayBridge({surface,fetchImpl=fetch,onSettings=()=>{},onStatus=()=>{},interval=1000}){
  let stopped=false,timer=null,busy=false,frame=null,controller=null;
  async function poll(){
    if(stopped||busy)return;busy=true;controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),2500);
    try{
      const response=await fetchImpl('/api/display',{headers:{'X-LumenOS-Layout':'regions-v2'},cache:'no-store',credentials:'omit',signal:controller.signal});
      if(!response.ok)throw Error('Display bridge unavailable');
      const raw=await response.text();if(raw.length>1048576)throw Error('Display feed too large');
      const value=JSON.parse(raw);if(stopped)return;
      const previous=frame;frame=value.display;
      try{surface.apply(value.display,{textScale:value.settings?.textScale??1});}catch(error){frame=previous;throw error;}
      onSettings(value.settings,value.revision);onStatus('connected');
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
    stop(){stopped=true;clearTimeout(timer);controller?.abort();},
  };
}
