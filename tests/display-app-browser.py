"""Full kiosk HTML + fake fixed-origin control feed; no device."""
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
import json
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright()as p:
        browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1080,'height':1920})
        frame={'schema':1,'generation':'synthetic-service','seq':1,'entries':[{'publisher':'sample-agent','revision':9,'remaining_ms':120000,'message':{'schema':1,'id':'news','type':'list','placement':'stage','title':'Sample headlines','size':'glance','content':{'items':[{'title':'Sample headline: a readable display','source':'Sample publisher','link':'https://example.org/sample'}]}}}]}
        calls=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        def api(route):
            if route.request.method=='POST':
                calls.append(json.loads(route.request.post_data));frame['entries']=[];frame['seq']+=1
                route.fulfill(json={'status':'dismissed'})
            else:route.fulfill(json={'display':frame,'revision':1,'settings':{'units':'C','idleSleepSec':120}})
        page.route('**/api/display**',api)
        page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
        expect(page.locator('#agentDisplay')).to_be_visible();expect(page.locator('#agentDisplay h2')).to_have_text('Sample headlines')
        assert page.locator('#agentDisplay').get_attribute('data-size')=='glance'
        assert page.locator('#agentDisplay h2').evaluate('(x)=>getComputedStyle(x).fontSize')=='64px'
        assert page.locator('#agentDisplay .typed-display').evaluate('(x)=>getComputedStyle(x).paddingTop')=='200px'
        page.screenshot(path=str(ROOT/'evidence/display-v1/full-kiosk-stage.png'))
        page.locator('#agentDisplay').get_by_role('button',name='Close',exact=True).click()
        expect(page.locator('#agentDisplay')).to_be_hidden()
        page.wait_for_timeout(1100)
        assert calls==[{'publisher':'sample-agent','id':'news','revision':9}],calls
        assert not errors,errors
        browser.close();print('Full kiosk show/close, approved Stage tokens and revision-bound dismissal PASS')
finally:server.shutdown();server.server_close()
