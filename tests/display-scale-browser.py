"""Maximum admitted payloads at every owner text scale. Local samples only."""
import argparse
import struct
import zlib
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser();parser.add_argument('--placement',choices=['toast','card','half','stage'],default='stage');args=parser.parse_args()
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
def png_chunk(name,data):return struct.pack('!I',len(data))+name+data+struct.pack('!I',zlib.crc32(name+data))
PIXEL=b'\x89PNG\r\n\x1a\n'+png_chunk(b'IHDR',struct.pack('!IIBBBBB',1,1,8,2,0,0,0))+png_chunk(b'IDAT',zlib.compress(b'\x00\x14\x28\x3c'))+png_chunk(b'IEND',b'')
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright()as p:
        browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        count=pages=0
        for width,height,dpr in [(1080,1920,1),(1120,860,1),(540,960,2)]:
            page=browser.new_page(viewport={'width':width,'height':height},device_scale_factor=dpr)
            page.route('**/api/display/assets/**',lambda route:route.fulfill(content_type='image/png',body=PIXEL))
            for scale in [.85,1,1.25,1.5]:
                for kind in ['text','list','table','notify','image','gallery','media','audio']:
                    page.goto(f'http://127.0.0.1:{server.server_port}/tests/fixtures/display-preview.html?maximum=1&type={kind}&scale={scale}&placement={args.placement}')
                    page.wait_for_function('window.previewReady===true')
                    if kind in ('image','gallery'):assert page.locator('.display-image:visible').count()==1
                    page.locator('.display-image:visible').evaluate_all('(images)=>Promise.race([Promise.all(images.map(image=>image.decode())),new Promise((_,reject)=>setTimeout(()=>reject(Error("Visible image decode stalled")),3000))])')
                    if kind in ('image','gallery','list'):
                        assert page.locator('.display-picture .display-unavailable:visible').count()==0
                    result=page.evaluate('''()=>{
                      const host=document.querySelector('.typed-display'),view=window.displayView;
                      const total=Number(document.querySelector('.display-counter').textContent.split('/')[1]);
                      let checked=0;
                      for(let i=0;i<total;i++){
                        if(host.scrollHeight>host.clientHeight+1)throw Error('vertical overflow page '+i+' '+host.scrollHeight+'/'+host.clientHeight);
                        if(document.documentElement.scrollWidth>innerWidth)throw Error('horizontal overflow');
                        const h=host.querySelector('.display-head').getBoundingClientRect(),b=host.querySelector('.display-body').getBoundingClientRect(),f=host.querySelector('.display-footer').getBoundingClientRect();
                        if(h.bottom>b.top+1||(getComputedStyle(host.querySelector('.display-footer')).display!=='none'&&b.bottom>f.top+1))throw Error('band overlap');
                        checked++;view.next();
                      }
                      return checked;
                    }''')
                    if width==1080 and args.placement=='stage':
                        values=page.locator('.typed-display').evaluate('''(host)=>Object.fromEntries(['display','hero','title','glance','read','meta'].map(name=>{const probe=document.createElement('span');probe.style.position='fixed';probe.style.visibility='hidden';probe.style.fontSize='var(--type-'+name+')';host.append(probe);const value=parseFloat(getComputedStyle(probe).fontSize);probe.remove();return [name,value];}))''')
                        assert all(abs(values[key]-expected*scale)<.001 for key,expected in dict(display=150,hero=120,title=64,glance=48,read=36,meta=28).items()),values
                        assert page.locator('.display-head h2').evaluate('(x)=>Number.parseFloat(getComputedStyle(x).fontSize)')==64*scale
                        assert abs(page.locator('.display-source').evaluate('(x)=>Number.parseFloat(getComputedStyle(x).fontSize)')-28*scale)<.01
                        assert page.locator('.typed-display').evaluate('(x)=>getComputedStyle(x).paddingTop')=='200px'
                        assert page.locator('.typed-display').evaluate('(x)=>getComputedStyle(x).paddingLeft')=='60px'
                    # Owner controls are not drawn on the glass but must really take keyboard focus.
                    assert page.get_by_role('button',name='Close',exact=True,include_hidden=True).evaluate('(b)=>{b.focus();return document.activeElement===b}')
                    # No touch: multi-page content shows page dots; Previous/Next stay keyboard-reachable.
                    if page.locator('.display-dots i').count()>1:assert page.get_by_role('button',name='Next',exact=True).evaluate('(b)=>{b.focus();return document.activeElement===b}')
                    if page.locator('.display-dots i').count()>1:assert page.locator('.display-dots').is_visible()
                    path=ROOT/f'evidence/display-v1/scale-{args.placement}-{scale}-{kind}-{width}x{height}-dpr{dpr}.png'
                    page.screenshot(path=str(path));count+=1;pages+=result
                print(f'{args.placement} {width}x{height} scale {scale}: all eight types PASS',flush=True)
            page.close()
        browser.close();print(f'{args.placement}: {count} maximum-content scale/view states; {pages} pages checked without overlap/scroll; all four factors PASS')
finally:server.shutdown();server.server_close()
