"""Regions-v2 in the real kiosk, maximum content at every owner type scale."""
from functools import partial
import re
# The API4 bridge negotiates schema 2 on both requests (apps/display-bridge.js DISPLAY_URL/FACE_URL).
DISPLAY_RE=re.compile(r'/api/display(\?schema=2)?$');FACE_RE=re.compile(r'/api/face(\?schema=2)?$')
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
try:
 with sync_playwright()as p:
  browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-gpu'])
  for scale in [.85,1,1.25,1.5]:
   page=browser.new_page(viewport={'width':1080,'height':1920});errors=[];page.emulate_media(reduced_motion='reduce');page.on('pageerror',lambda e:errors.append(str(e)))
   frame={'schema':1,'generation':'regions','seq':1,'entries':[]};headers=[]
   def api(r):
    headers.append(r.request.headers)
    r.fulfill(json={'display':frame,'settings':{'textScale':scale,'units':'F'},'revision':1})
   page.route(DISPLAY_RE,api)
   def row(id,placement='card',type='text'):
    content={'body':'W'*8192}if type=='text'else {'columns':['A'*80]*6,'rows':[['W'*256]*6]*20}if type=='table'else {'items':[{'title':'W'*160,'subtitle':'W'*512}for i in range(20)]}if type=='list'else {'text':'W'*512}
    return {'publisher':'agent','revision':1,'remaining_ms':120000,'message':{'schema':1,'id':id,'type':type,'placement':placement,'size':'read','title':'T'*120,'content':content}}
   page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native');page.evaluate('document.fonts.ready')
   for placement in ['card','stage']:
    for type in ['text','list','table']:
     frame['entries']=[row(type+placement,placement,type)]+[row('toast'+str(i),'toast','notify')for i in range(3)];frame['seq']+=1
     expect(page.locator('.display-window')).to_have_count(3 if scale==1.5 else 4);expect(page.locator('#agentDisplay')).to_have_attribute('data-mode',placement if placement=='stage'else 'ambient')
     expect(page.locator('.display-window').first).to_have_attribute('data-window-placement',placement)
     expect(page.locator('.display-window').first).to_have_attribute('data-type',type)
     page.evaluate('document.fonts.ready');page.wait_for_timeout(800)
     result=page.evaluate('''()=>{const box=e=>e.getBoundingClientRect(),main=box(document.querySelector('.display-placement-lane')),toast=box(document.querySelector('.display-toast-lane')),head=box(document.querySelector('#screen>header'));
       return {mainTop:main.top,mainBottom:main.bottom,toastTop:toast.top,toastBottom:toast.bottom,headBottom:head.bottom,
       footer:getComputedStyle(document.querySelector('.band-bottom')).visibility,overflow:[...document.querySelectorAll('.display-window .display-body')].some(e=>e.scrollHeight>e.clientHeight+1)}}''')
     assert result['mainTop']>=result['headBottom']-1,(scale,placement,type,result)
     assert result['toastBottom']+12<=result['mainTop'],(scale,placement,type,result)
     assert 460<=result['toastTop']<=461 and result['toastBottom']<=701,(scale,placement,type,result)
     assert result['footer']==('hidden'if placement=='stage'else 'visible'),result
     assert not result['overflow'],(scale,placement,type,result)
     assert page.locator('.display-notice').evaluate_all('(nodes)=>nodes.every(e=>{const r=e.getBoundingClientRect();return r.width>100&&r.left>=60&&r.right<=1021&&r.height>=24})'),(scale,placement,type,'toast text bounds')
     assert page.locator('.display-notice').evaluate_all('(nodes)=>nodes.every(e=>{const host=e.querySelector(".display-notice-text"),t=host&&document.createTreeWalker(host,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.textContent.trim()?1:3}).nextNode();if(!t)return false;const range=document.createRange();range.setStart(t,0);range.setEnd(t,1);const r=range.getBoundingClientRect(),b=e.getBoundingClientRect();return r.top>=b.top-2&&r.bottom<=b.bottom+2&&r.left>=b.left&&r.right<=b.right})'),(scale,placement,type,'visible toast text')
     assert page.locator('.display-notice').evaluate_all('(nodes)=>nodes.every(e=>{const p=e.getBoundingClientRect(),t=e.querySelector(".display-notice-text").getBoundingClientRect();return t.left-p.left<=32})'),(scale,placement,type,'adjacent accent')
     assert page.locator('#clock').is_visible() and page.locator('#weather').is_visible()
     out=ROOT/'evidence/regions-v2';out.mkdir(exist_ok=True,parents=True)
     # Capture an independently loaded copy of this exact frame: retain the live
     # transition test above, while avoiding incremental-damage capture artifacts.
     capture=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-gpu']);shot=capture.new_page(viewport={'width':1080,'height':1920});shot.emulate_media(reduced_motion='reduce');shot.route(DISPLAY_RE,api)
     shot.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
     expect(shot.locator('.display-window').first).to_have_attribute('data-type',type)
     shot.evaluate('document.fonts.ready');shot.wait_for_timeout(800)
     shot.screenshot(path=str(out/f'{placement}-{type}-{scale}.png'),animations='disabled');capture.close()

   # Clear the new foreground; neither a former Main nor a former Stage returns.
   frame['entries']=[];frame['seq']+=1;expect(page.locator('#agentDisplay')).to_be_hidden()
   assert page.locator('.display-window').count()==0;assert not errors,errors
   assert any(h.get('x-lumenos-layout')=='regions-v2'for h in headers)
   page.close()
  browser.close();print('Regions-v2: 24 maximum-content scale/placement/type cases; isolated toasts, Header/Footer and no resurrection PASS')
finally:server.shutdown();server.server_close()
