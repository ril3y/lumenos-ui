"""Local-only browser contract check. Run from the repo root."""
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        count=0
        for width,height,scale in [(1080,1920,1),(1120,860,1),(540,960,2)]:
            page=browser.new_page(viewport={'width':width,'height':height},device_scale_factor=scale)
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            for kind in ['list','text','table','image','gallery','media','audio','notify']:
                page.goto(f'http://127.0.0.1:{server.server_port}/tests/fixtures/display-preview.html?type={kind}')
                page.wait_for_function('window.previewReady===true')
                assert page.locator('.typed-display').is_visible()
                assert page.get_by_role('button',name='Close',exact=True).is_visible()
                assert page.locator('script[src^="http"], video, audio, a').count()==0
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),kind
                # Samples must fit the display; maximum admitted content can use vertical scrolling.
                assert page.locator('.typed-display').evaluate('(x)=>x.scrollHeight<=x.clientHeight+1'),(kind,width,height)
                page.screenshot(path=str(ROOT/f'evidence/display-v1/{kind}-{width}x{height}-dpr{scale}.png'))
                if kind=='list':
                    close=page.get_by_role('button',name='Close',exact=True).element_handle()
                    page.evaluate('window.displayView.tick()')
                    assert close.evaluate('(x)=>x===document.querySelector(".display-head button")')
                    page.get_by_role('button',name='Next',exact=True).click()
                    assert '3 /' not in page.locator('.display-counter').inner_text() # single step only
                page.get_by_role('button',name='Close',exact=True).click()
                assert page.locator('.typed-display').is_hidden()
                assert not errors,errors
                count+=1
            page.close()
        browser.close()
        print(f'{count} browser states PASS; screenshots in evidence/display-v1')
finally:
    server.shutdown();server.server_close()
