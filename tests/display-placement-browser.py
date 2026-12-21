"""Ambient cards/toasts vs explicit half/stage, in the real kiosk shell."""
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright,expect
import json
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright()as p:
        browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        for scale in [.85,1,1.25,1.5]:
            page=browser.new_page(viewport={'width':1080,'height':1920});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            entries=[];seq=1;dismissed=[]
            def row(id,body,placement=None):
                message={'schema':1,'id':id,'type':'text','title':'Example','content':{'body':body}}
                if placement:message['placement']=placement
                return {'publisher':'sample-agent','revision':1,'remaining_ms':120000,'message':message}
            entries[:]=[row('one','First card'),row('two','Second card')]
            def api(route):
                if route.request.method=='POST':
                    value=json.loads(route.request.post_data);dismissed.append(value['id']);entries[:]=[r for r in entries if r['message']['id']!=value['id']];route.fulfill(json={'status':'dismissed'})
                else:route.fulfill(json={'display':{'schema':1,'generation':'synthetic','seq':seq,'entries':entries},'settings':{'units':'C','textScale':scale},'revision':1})
            page.route('**/api/display**',api)
            page.goto(f'http://127.0.0.1:{server.server_port}/?kiosk=1&input=native')
            expect(page.locator('#agentDisplay')).to_have_attribute('data-mode','ambient')
            expect(page.locator('.display-window')).to_have_count(2)
            expect(page.locator('#clock')).to_be_visible();expect(page.locator('#weather')).to_be_visible()
            assert page.locator('#agentDisplay').evaluate('(x)=>getComputedStyle(x).backgroundColor')=='rgba(0, 0, 0, 0)'
            def bounds():
                return page.locator('.display-window').evaluate_all('''nodes=>nodes.every(x=>{const r=x.getBoundingClientRect();return r.left>=60&&r.right<=1020&&r.top>=440&&r.bottom<=1440&&x.scrollHeight<=x.clientHeight+1;})''')
            assert bounds()
            page.screenshot(path=str(ROOT/f'evidence/display-v1/ambient-two-cards-{scale}.png'))
            entries[:]=[row('notice','Hello','toast')];seq+=1
            expect(page.locator('.display-window')).to_have_count(1);expect(page.locator('.display-window')).to_have_attribute('data-window-placement','toast');assert bounds()
            for placement in ['half','stage']:
                entries[:]=[row('explicit-'+placement,'Explicit placement',placement)];seq+=1
                expect(page.locator('#agentDisplay')).to_have_attribute('data-mode',placement)
                page.screenshot(path=str(ROOT/f'evidence/display-v1/placement-{placement}-{scale}.png'))
            entries[:]=[row('card-'+str(i),'Short card')for i in range(7)];seq+=1
            expect(page.locator('#agentDisplay')).to_have_attribute('data-mode','ambient')
            expect(page.locator('.display-window').first).to_be_visible();page.wait_for_timeout(1200)
            assert 2<=page.locator('.display-window').count()<=5
            assert 'card-0'in dismissed,dismissed
            assert bounds();assert not errors,errors
            page.close()
        browser.close();print('All four text scales: two ambient cards + toast + explicit half/stage + oldest eviction PASS')
finally:server.shutdown();server.server_close()
