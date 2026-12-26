"""Setup card on the real renderer (1080x1920): shows from a ready feed; at every text scale (0.85-1.5) and with
the longest admitted IPv4 and IPv6 origins, the card stays in the middle field and every line and the whole QR
code sit inside its visible (unfaded) area with nothing scrolled away; type never under 28 px. Hides on
show_setup false, a changed address, a failed poll and sleep."""
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
import json,sys,time
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
SHOTS=Path(sys.argv[1]) if len(sys.argv)>1 else None
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
FP='c1e9269d9109284d237ea004b2b57921f9abe26c6526d2962c37f312f404941e'
feed={'setup':{'schema':1,'base_url':'https://192.168.1.196:8443','certificate_sha256':FP,'owner_signed_in':False,'show_setup':True,'status':'ready','ts':1},
      'entries':[],'fail':False,'awake':True}
feed['scale']=1
def display(route,req=None):
    if feed['fail']:return route.fulfill(status=503,body='')
    entries=feed['entries']
    route.fulfill(json={'display':{'schema':1,'generation':'t','seq':len(entries)+1,'entries':entries},'settings':{'units':'F','textScale':feed['scale']},'revision':1,'setup':feed['setup']})
FADE=40  # setup.css mask fade at the top and bottom edges
LONGEST=('https://255.255.255.255:65535','https://[fd12:3456:789a:bcde:f012:3456:789a:bcde]:65535')
def fit_matrix(b):
    out=[]
    for scale in (.85,1,1.25,1.5):
        for url in LONGEST:
            feed['scale']=scale;feed['setup']['base_url']=url
            pg=b.new_page(viewport={'width':1080,'height':1920});pg.emulate_media(reduced_motion='reduce')
            pg.route('**/api/display?*',display);pg.route('**/api/display/indicator*',lambda r,req=None:r.fulfill(json={}))
            pg.route('**/state.json?*',lambda r,req=None:r.fulfill(json={'scene':'night','awake':True,'auto':False}))
            pg.route('**/conditions.json?*',lambda r,req=None:r.fulfill(status=404,body=''))
            pg.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
            pg.locator('#setupLayer .setup-card').wait_for(timeout=8000);pg.evaluate('document.fonts.ready.then(()=>true)');pg.wait_for_timeout(700)
            g=pg.evaluate('''()=>{const c=document.querySelector('#setupLayer .setup-card'),r=c.getBoundingClientRect();
              const parts=[...c.querySelectorAll('h2,p,svg')].filter(e=>e.getClientRects().length).map(e=>{const q=e.getBoundingClientRect();return {tag:e.tagName,top:q.top,bottom:q.bottom,left:q.left,right:q.right}});
              const sizes=[...c.querySelectorAll('h2,p')].map(e=>parseFloat(getComputedStyle(e).fontSize));
              return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,client:c.clientHeight,scroll:c.scrollHeight,parts,min:Math.min(...sizes)}}''')
            where=f'scale {scale} {url}'
            assert g['top']>=440-0.5 and g['bottom']<=1440+0.5,(where,g)
            assert g['scroll']<=g['client']+0.5,(where,'content scrolled away',g)
            assert any(x['tag'].lower()=='svg' for x in g['parts']),(where,'QR missing')
            for x in g['parts']:
                assert x['top']>=g['top']+FADE-0.5 and x['bottom']<=g['bottom']-FADE+0.5,(where,'in the fade or clipped',x,g)
                assert x['left']>=g['left']-0.5 and x['right']<=g['right']+0.5,(where,'clipped sideways',x,g)
            assert g['min']>=28*min(scale,1)-0.01,(where,g['min'])
            out.append((scale,url,round(g['bottom']-g['top'])))
            pg.close()
    feed['scale']=1;feed['setup']['base_url']='https://192.168.1.196:8443'
    return out
try:
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        page=b.new_page(viewport={'width':1080,'height':1920});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        page.route('**/api/display?*',display);page.route('**/api/display/indicator*',lambda r,req=None:r.fulfill(json={}))
        page.route('**/state.json?*',lambda r,req=None:r.fulfill(json={'scene':'night','awake':feed['awake'],'auto':False,'ts':time.time()}))
        page.route('**/conditions.json?*',lambda r,req=None:r.fulfill(status=404,body=''))
        page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
        card=page.locator('#setupLayer .setup-card')
        card.wait_for(timeout=8000);page.evaluate('document.fonts.ready.then(()=>true)');page.wait_for_timeout(900)
        text=page.locator('#setupLayer').inner_text()
        assert 'Set up this mirror' in text and 'https://192.168.1.196:8443' in text and 'F4:04:94:1E' in text,text
        assert page.locator('#setupLayer svg.display-qr').count()==1
        geo=page.evaluate('''()=>{const r=document.querySelector('#setupLayer .setup-card').getBoundingClientRect();
          const small=[...document.querySelectorAll('#setupLayer *')].filter(e=>e.childElementCount===0&&e.textContent.trim()).map(e=>parseFloat(getComputedStyle(e).fontSize));
          return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,min:Math.min(...small)}}''')
        assert geo['top']>=440-0.5 and geo['bottom']<=1440+0.5 and geo['left']>=59.5 and geo['right']<=1020.5,geo
        assert geo['min']>=28-0.01,geo
        if SHOTS:page.screenshot(path=str(SHOTS/'setup-card.png'))
        def hidden_after(change,undo,what):
            change();page.wait_for_timeout(2600)
            assert page.locator('#setupLayer').is_hidden(),what+' should hide the card'
            undo();card.wait_for(timeout=6000)
        hidden_after(lambda:feed['setup'].update(show_setup=False),lambda:feed['setup'].update(show_setup=True),'show_setup false')
        hidden_after(lambda:feed['setup'].update(status='address_changed',base_url=None),lambda:feed['setup'].update(status='ready',base_url='https://192.168.1.196:8443'),'address change')
        hidden_after(lambda:feed.update(fail=True),lambda:feed.update(fail=False),'failed poll')
        hidden_after(lambda:feed.update(awake=False),lambda:feed.update(awake=True),'sleep')
        assert not errors,errors
        print('fit matrix (scale, origin, card height)',fit_matrix(b))
        print('setup card geometry',geo)
        b.close()
    print('Setup card PASS')
finally:server.shutdown();server.server_close()
