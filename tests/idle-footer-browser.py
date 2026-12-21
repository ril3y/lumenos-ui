"""Idle footer stays inside y 1440–1860 at every text size with long but ordinary content
(code-lulu review of f12e078: forecast grew into Main at 1.25/1.5). Fewer items, then clamps;
type never shrinks."""
from datetime import date,timedelta
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
import time
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
CASES={'long':({'tempF':79,'desc':'Partly cloudy'},103,-10,'High tide in 12 hours','Long example location'),
       'ordinary':({'tempF':72,'desc':'Overcast'},72,57,'Rising · High 9:59 PM','Placida')}
try:
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        for name,(now,hi,lo,tide,loc) in CASES.items():
            for scale in [.85,1,1.25,1.5]:
                page=b.new_page(viewport={'width':1080,'height':1920});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                page.route('**/api/display**',lambda r,req=None,s=scale:r.fulfill(json={'display':{'schema':1,'generation':'t','seq':1,'entries':[]},'settings':{'units':'F','textScale':s},'revision':1}))
                page.route('**/state.json?*',lambda r,req=None:r.fulfill(json={'scene':'day','awake':True,'auto':False}))
                cond={'ok':True,'ts':time.time(),'temperatureUnit':'F','weather':{**now,'forecast':[{'date':str(date.today()+timedelta(days=i)),'hiF':hi,'loF':lo,'desc':'Partly cloudy'} for i in range(5)]},'tide':{'text':tide,'phase':.5,'loc':loc}}
                page.route('**/conditions.json?*',lambda r,req=None,c=cond:r.fulfill(json=c))
                page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native');expect(page.locator('.fc-day')).to_have_count(5)
                page.evaluate('document.fonts.ready.then(()=>true)');page.wait_for_timeout(2600)
                r=page.evaluate('''()=>{const band=document.querySelector('.band-bottom');const kids=[...band.querySelectorAll('.fc-day,.fc-name,.fc-high,.fc-low,.fc-icon,.tide svg,.tide>div,.tide small')].filter(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none');
                  const ys=kids.map(e=>e.getBoundingClientRect());return {top:Math.min(...ys.map(r=>r.top)),bottom:Math.max(...ys.map(r=>r.bottom)),fit:band.getAttribute('data-fit'),days:[...band.querySelectorAll('.fc-day')].filter(e=>getComputedStyle(e).display!=='none').length,
                  over:band.scrollHeight>band.clientHeight+1,sh:band.scrollHeight,ch:band.clientHeight,right:Math.max(...ys.map(r=>r.right))}}''')
                assert r['top']>=1440-0.5 and r['bottom']<=1860+0.5 and r['right']<=1020.5 and r['days']>=3,(name,scale,r)
                assert not errors,errors
                if name=='long':page.screenshot(path=f'/tmp/claude-1000/s/242846329742/scratchpad/polish/footer-{scale}.png')
                print(name,scale,r,flush=True);page.close()
        b.close()
    print('Idle footer fits y 1440-1860 at all four text sizes PASS')
finally:server.shutdown();server.server_close()
