"""Review regressions (code-lulu, 2026-12-21): the hidden Close is really keyboard-operable on
toasts/notifications, page dots never leave the card, and a re-created window never refills
the lifetime line. Waits for fonts and the arrival animation before measuring."""
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
def ready(page):
    page.wait_for_function('window.previewReady===true');page.evaluate('document.fonts.ready.then(()=>true)');page.wait_for_timeout(600)
try:
    with sync_playwright()as p:
        browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1080,'height':1920});base=f'http://127.0.0.1:{server.server_port}/tests/fixtures/display-preview.html'
        for placement in ['toast','card']:
            page.goto(base+f'?type=notify&placement={placement}');ready(page)
            page.locator('.display-window').focus();page.keyboard.press('Tab')
            focused=page.evaluate('()=>({text:document.activeElement?.textContent,opacity:getComputedStyle(document.activeElement).opacity})')
            assert focused['text']=='Close' and focused['opacity']=='1',(placement,focused)
            page.keyboard.press('Enter');page.wait_for_timeout(100)
            assert page.locator('.display-window').count()==0,placement
        page.goto(base+'?maximum=1&type=text&placement=stage&scale=1.5');ready(page)
        total=int(page.locator('.display-counter').text_content().split('/')[1])
        assert total>7,total
        for i in range(total):
            state=page.evaluate('''()=>{const h=document.querySelector('.typed-display'),dots=[...h.querySelectorAll('.display-dots i')],on=h.querySelector('.display-dots i.on').getBoundingClientRect(),box=h.getBoundingClientRect();
              return {count:dots.length,inside:on.left>=box.left&&on.right<=box.right,last:dots.at(-1).getBoundingClientRect().right<=box.right}}''')
            assert state['count']<=7 and state['inside'] and state['last'],(i,state)
            page.evaluate('window.displayView.next()')
        page.goto(base+'?type=text&placement=card');ready(page)
        result=page.evaluate('''async()=>{window.displayView.dispose();window.fakeNow=0;const {createDisplaySurface}=await import('/apps/display.js');
          const v=createDisplaySurface({host:document.querySelector('#display'),clock:()=>window.fakeNow});v.show('review',{schema:1,id:'lifetime',type:'text',title:'Synthetic',ttl_s:120,content:{body:'A short example'}});
          window.fakeNow=60000;v.tick();const line=()=>Number(document.querySelector('.display-lifetime').style.getPropertyValue('--lifetime'));
          const before=line();v.setTextScale(1.25);const after=line();v.setTextScale(1);return {before,after,again:line()}}''')
        assert abs(result['before']-.5)<.01 and result['after']<=result['before']+1e-9 and result['again']<=result['before']+1e-9,result
        # Multi-page content advances on its own (there is no touch): under a fake clock a
        # 6x6 table card moves 1 -> 2 -> 3 -> 4 at 11 s steps, with new cells and the active dot moving.
        page.goto(base+'?type=table&placement=card');ready(page)
        page.evaluate('''async()=>{window.displayView.dispose();window.pageNow=0;const {createDisplaySurface}=await import('/apps/display.js');
          const v=createDisplaySurface({host:document.querySelector('#display'),clock:()=>window.pageNow});window.pageView=v;
          v.show('review',{schema:1,id:'paging',type:'table',title:'Measured table',ttl_s:120,placement:'card',
            content:{columns:Array.from({length:6},(_,i)=>({label:'Column '+i,priority:i})),
              rows:Array.from({length:6},(_,r)=>Array.from({length:6},(_,c)=>'R'+r+'C'+c+' '+'data '.repeat(10)))}})}''')
        page.wait_for_timeout(400);frames=[]
        for now in (0,11000,22000,33000):
            page.evaluate('(now)=>{window.pageNow=now;window.pageView.tick()}',now);page.wait_for_timeout(100)
            frames.append(page.evaluate('''()=>({counter:document.querySelector('.display-counter').textContent,
              cells:[...document.querySelectorAll('.display-table td')].map(x=>x.textContent).join('|'),
              dot:[...document.querySelectorAll('.display-dots i')].findIndex(x=>x.classList.contains('on'))})'''))
        assert int(frames[0]['counter'].split('/')[1])>=4,frames
        assert [f['counter'].split('/')[0].strip() for f in frames]==['1','2','3','4'],frames
        assert len({f['cells'] for f in frames})==4 and len({f['dot'] for f in frames})==4,frames
        browser.close()
    print('Keyboard Close on toast/notify, bounded page dots, non-refilling lifetime and automatic paging PASS')
finally:server.shutdown();server.server_close()
