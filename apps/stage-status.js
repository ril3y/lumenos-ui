/* Media status for the stage layer: the one request it makes besides its two fixed media URLs. Read-only GET on
 * the kiosk channel, same origin, no credentials, 1 s abort, 16 KiB cap. Resolves the status object or null. */
export const MEDIA_STATUS_URL='/api/media/status';
export async function fetchMediaStatus({fetchImpl=fetch,timeoutMs=1000}={}){
  const pending=new AbortController(),timeout=setTimeout(()=>pending.abort(),timeoutMs);
  try{
    const response=await fetchImpl(MEDIA_STATUS_URL,{cache:'no-store',credentials:'omit',signal:pending.signal});
    if(!response.ok)return null;
    const raw=await response.text();if(raw.length>16384)return null;
    const value=JSON.parse(raw);return value&&typeof value==='object'&&!Array.isArray(value)?value:null;
  }catch{return null;}
  finally{clearTimeout(timeout);}
}
