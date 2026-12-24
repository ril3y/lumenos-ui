/* Renderer ACK transport: the only place that knows the endpoint (contract section 3, "paired renderer ACK").
 * POST on the existing kiosk channel, same shape as the dismissal proxy (/api/display/dismiss -> control /dismiss):
 * same origin, no credentials, the X-LumenOS-Request CSRF marker, JSON body {indicator_seq, voice_seq, visible}.
 * If control lands the ACK on a different path, change VOICE_ACK_URL and nothing else. */
export const VOICE_ACK_URL='/api/display/ack';
export async function postVoiceAck(body,{fetchImpl=fetch,timeoutMs=1500}={}){
  const pending=new AbortController(),timeout=setTimeout(()=>pending.abort(),timeoutMs);
  try{
    const response=await fetchImpl(VOICE_ACK_URL,{method:'POST',headers:{'Content-Type':'application/json','X-LumenOS-Request':'1'},
      body:JSON.stringify(body),credentials:'omit',cache:'no-store',signal:pending.signal});
    return !!response?.ok;
  }catch{return false;}
  finally{clearTimeout(timeout);}
}
