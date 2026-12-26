"""First boot: conditions.json is missing, then stale (1970 stamp), then fresh. The face must show
weather and tides within one 15 s waiting poll of the fresh file, not a 60 s one."""
from datetime import date,timedelta
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
import time
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
phase={'v':'missing'};hits=[]
def conditions(route,req=None):
    hits.append((time.monotonic(),phase['v']))
    if phase['v']=='missing':return route.fulfill(status=404,body='')
    ts=1000.0 if phase['v']=='stale' else time.time()
    route.fulfill(json={'ok':True,'ts':ts,'weather':{'tempF':72,'temp':'72°','desc':'Overcast','forecast':[{'date':str(date.today()+timedelta(days=i)),'hiF':75,'loF':60,'desc':'Clear'} for i in range(5)]},'tide':{'text':'Rising · High 9:59 PM','phase':.3,'loc':'Test'}})
try:
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        page=b.new_page(viewport={'width':1080,'height':1920});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        page.route('**/api/display**',lambda r,req=None:r.fulfill(json={'display':{'schema':1,'generation':'t','seq':1,'entries':[]},'settings':{'units':'F'},'revision':1}))
        page.route('**/state.json?*',lambda r,req=None:r.fulfill(json={'scene':'day','awake':True,'auto':False}))
        page.route('**/conditions.json?*',conditions)
        page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
        page.wait_for_timeout(16_500)
        assert page.locator('.fc-day').count()==0,'forecast shown while conditions missing'
        phase['v']='stale';page.wait_for_timeout(15_500)
        assert page.locator('.fc-day').count()==0,'forecast shown from a 1970-stamped file'
        phase['v']='fresh';t0=time.monotonic()
        page.locator('.fc-day').first.wait_for(timeout=16_500)
        took=time.monotonic()-t0
        waiting=[h for h in hits if h[1]!='fresh'];gaps=[round(b2[0]-a[0],1) for a,b2 in zip(waiting,waiting[1:])]
        assert all(13<=g<=17 for g in gaps),('waiting polls not ~15 s',gaps)
        n=len(hits);page.wait_for_timeout(20_000)
        assert len(hits)==n,('still polling every 15 s after weather went live',len(hits)-n)
        assert not errors,errors
        print(f'waiting gaps {gaps}; forecast shown {took:.1f}s after fresh file; no 15 s polls once live')
        b.close()
    print('Conditions after boot PASS')
finally:server.shutdown();server.server_close()
