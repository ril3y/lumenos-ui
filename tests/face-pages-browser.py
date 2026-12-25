"""Face pages in the real kiosk (face-pages spec sections 2, 6 and 8). Local fixtures only; no device or network.

  1. six maximum pages (the shared limits.json: 60 containers, 90 placements, max-length non-ASCII names) at four scales: each page renders
     when its window is active, its boxes fit, and the toast lane sits in that page's slot rect.
  2. page cross-fade at a window boundary with a fake clock: the leaving page fades out as an inert copy while the
     entering page fades in (600 ms); the card and toasts stay; the Main/toast lanes move to the new slot rects.
  3. asleep at sleep time with a toast still visible: face boxes hide, agent content does not, awake stays true.
  4. preview of a non-Home page ignores the rules (a window boundary passes) and its expiry restores the stored
     face at its CURRENT scheduled page, not the page shown before the preview.
  5. an API3 platform (schema-1 delivery, the ?schema=2 query ignored) renders today's single-page face.

  6. motion page: present fades it in over fadeInMs, the hold outlasts an unknown sensor, fadeOutMs back to Home.

  7. a page with a smaller toast slot hides overflow toasts without dismissing them.

  python3 tests/face-pages-browser.py [six|fade|sleep|preview|api3|motion|overflow]"""
import copy,importlib.util,json,sys
from datetime import datetime
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
SCALES=[.85,1,1.25,1.5]
BASE=json.loads((HERE/'fixtures/face/valid/default.json').read_text())
RULES={'sleep':{'enabled':False,'start':'22:30','end':'06:30','days':[0,1,2,3,4,5,6],'wakeOnMotion':False},'windows':[],
       'motion':{'page':None,'holdS':60,'fadeInMs':600,'fadeOutMs':1500}}
ALL=[0,1,2,3,4,5,6]
def at(when):
    """Pin the kiosk's fake clock (America/New_York, as in face-parity-browser.py)."""
    M.NOW=when;M.NOW_S=when.timestamp()
def doc(pages,**rules):
    r=copy.deepcopy(RULES)
    for k,v in rules.items():r[k]=v
    return {'schema':2,'canvas':BASE['canvas'],'theme':BASE['theme'],'pages':pages,'rules':r}
def home():return {'id':'home','name':'Home','containers':copy.deepcopy(BASE['containers'])}
def page(id,name,toast_y=460,main_y=440,now_y=60):
    cs=copy.deepcopy(BASE['containers'])
    for c in cs:
        if c['id']=='toasts':c['y']=toast_y
        if c['id']=='main':c['y']=main_y;c['h']=min(1000,1860-main_y)
        if c['id']=='now':c['y']=now_y
    if now_y!=60:   # the clock box moved down: the wordmark box would overlap it, drop the wordmark
        cs=[c for c in cs if c['id']!='wordmark']
    return {'id':id,'name':name,'containers':cs}
def guides(n):
    return [{'id':f'kc-{i}','x':60+i*130,'y':1300,'w':120,'h':56,'z':0,'mode':'stack','align':'start','cycle':None,
             'visibility':{'when':'always','holdS':30,'fadeInMs':0,'fadeOutMs':0,'onUnknown':'show'},'apps':[{'app':'keep-clear','opts':{}}]}for i in range(n)]
def state(k):
    return k.page.evaluate("""()=>{const r=document.documentElement;return {page:r.getAttribute('data-face-page'),why:r.getAttribute('data-face-why'),
      asleep:r.hasAttribute('data-face-asleep'),face:r.getAttribute('data-face'),ghosts:document.querySelectorAll('.face-ghost').length,
      boxes:[...document.querySelectorAll('.face-box[data-box]')].map(e=>e.dataset.box)}}""")
def local(k):return k.page.evaluate("(()=>{const d=new Date();return [d.getDay(),d.getHours()*60+d.getMinutes(),d.getSeconds()]})()")
def fits(k):
    return k.page.evaluate("""()=>[...document.querySelectorAll('.face-box[data-box]')].filter(b=>b.getClientRects().length).every(b=>{const r=b.getBoundingClientRect();
      return [...b.querySelectorAll('.face-app:not([hidden]) > *')].filter(e=>e.getClientRects().length).every(e=>{const p=e.getBoundingClientRect();return p.top>=r.top-0.5&&p.bottom<=r.bottom+0.5})})""")
def lane(k,q):
    b=k.page.locator(q).bounding_box();return [round(b['x']),round(b['y']),round(b['width']),round(b['height'])]
def canonical(v):return len(json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=True))

def six(browser,port):
    """The shared maximum document (pages/valid/limits.json: six pages, 60 containers, 90 placements, 24-code-point
    non-ASCII names) with each page's toast slot moved, shown page by page through a window covering now."""
    at(datetime(2026,12,21,9,41,0))
    limits=json.loads((HERE/'fixtures/face/pages/valid/limits.json').read_text())
    for i,p in enumerate(limits['pages']):next(c for c in p['containers'] if c['id']=='toasts')['y']=[460,700,940,1180,1400,1600][i]
    n=0
    for scale in SCALES:
        for i,p in enumerate(limits['pages']):
            d=copy.deepcopy(limits);d['rules']=copy.deepcopy(RULES)
            if i:d['rules']['windows']=[{'page':p['id'],'start':'00:00','end':'23:59','days':ALL}]
            assert 16384<canonical(d)<=49152,canonical(d)
            k=M.Kiosk(browser,port,scale,[M.row('t1','toast',body='Sample toast')],face=(f'r{i+1}',d));k.settle()
            s=state(k);assert s['face']==f'r{i+1}' and s['page']==p['id'],('page shown',scale,p['id'],s)
            want_boxes=sorted(c['id'] for c in p['containers'] if c['apps'][0]['app'] not in ('agent-main','toasts','keep-clear'))
            assert sorted(s['boxes'])==want_boxes,(s['boxes'],want_boxes)
            assert fits(k),('boxes fit',scale,p['id'])
            want=next(c for c in p['containers'] if c['id']=='toasts');got=lane(k,'.display-toast-lane')
            assert got==[want['x'],want['y'],want['w'],want['h']],('toast lane in this page slot',scale,p['id'],got,want)
            assert not k.errors,k.errors;k.page.close();n+=1
    print(f'six maximum pages (limits.json) x four scales: {n} renders, each page shown by its window, boxes fit, toast lane per page PASS',flush=True)

def fade(browser,port):
    at(datetime(2026,12,21,8,59,52))   # Monday
    morning=page('morning','Morning',toast_y=1196,main_y=700,now_y=1460)
    morning['containers']=[c for c in morning['containers'] if c['id']!='footer']
    d=doc([home(),morning],windows=[{'page':'morning','start':'09:00','end':'10:00','days':[1]}])
    k=M.Kiosk(browser,port,1,[M.row('card','card','text','A card that must survive the page change.'),M.row('t1','toast',body='A toast too')],face=('r1',d))
    k.run(3000);assert local(k)[:2]==[1,539],local(k)
    s=state(k);assert s['page']=='home' and s['why']=='home' and s['ghosts']==0,s
    assert lane(k,'.display-toast-lane')==[470,460,550,240]
    windows=k.page.evaluate("[...document.querySelectorAll('.display-window')].map(e=>e.dataset.windowPlacement)")
    seen=[];fading=None
    for _ in range(40):
        k.run(250,step=250);s=state(k);seen.append((s['page'],s['ghosts'],local(k)))
        if s['ghosts'] and fading is None:
            fading=k.page.evaluate("""()=>({ghost:getComputedStyle(document.querySelector('.face-ghost')).transitionDuration,
              ids:document.querySelectorAll('.face-ghost [id]').length,
              entering:[...document.querySelectorAll('.face-box[data-box].shown')].map(e=>e.style.getPropertyValue('--fade-ms'))})""")
        if s['page']=='morning' and not s['ghosts'] and fading:break
    assert fading,('no cross-fade seen',seen)
    assert fading['ghost']=='0.6s' and fading['ids']==0 and fading['entering'] and all(x=='600ms' for x in fading['entering']),fading
    assert local(k)[:2]==[1,540],local(k)
    s=state(k);assert s['page']=='morning' and s['why']=='window' and 'footer' not in s['boxes'],s
    first=next(x for x in seen if x[0]=='morning');prev=seen[seen.index(first)-1]
    assert first[2][:2]==[1,540] and first[2][2]<=1 and prev[0]=='home' and (prev[2][1]==539 or prev[2][2]==0),('switched at 09:00, not before',first,prev)
    assert max(x[1] for x in seen)>0 and seen[-1][1]==0,('ghost removed after the fade',seen)
    after=k.page.evaluate("[...document.querySelectorAll('.display-window')].map(e=>e.dataset.windowPlacement)")
    assert sorted(after)==sorted(windows)==['card','toast'],('card and toast kept',windows,after)
    assert lane(k,'.display-toast-lane')==[470,1196,550,240],lane(k,'.display-toast-lane')
    assert k.page.evaluate("document.getElementById('clock').closest('[data-box=now]').getBoundingClientRect().y")==1460
    assert not k.errors,k.errors;k.page.close()
    print('cross-fade at 09:00: ghost 0.6 s with no ids, entering boxes 600 ms, card+toast kept, lanes moved PASS',flush=True)

def sleep(browser,port):
    at(datetime(2026,12,21,22,29,55))
    d=doc([home()],sleep={'enabled':True,'start':'22:30','end':'06:30','days':ALL,'wakeOnMotion':False})
    k=M.Kiosk(browser,port,1,[M.row('t1','toast',body='Still visible while the face sleeps')],face=('r1',d))
    k.run(2000);assert not state(k)['asleep']
    k.run(5000);s=state(k);assert local(k)[:2]==[1,1350] and s['asleep'] and s['why']=='sleep' and s['page']=='home',(local(k),s)
    k.run(1000);k.page.wait_for_timeout(800)   # CSS transitions run on real time, not the fake clock
    hidden=k.page.evaluate("[...document.querySelectorAll('.face-box[data-box]')].every(e=>getComputedStyle(e).visibility==='hidden')")
    assert hidden,'face boxes hidden at sleep time'
    toast=k.page.locator('.display-window[data-window-placement=toast]');expect(toast).to_be_visible()
    assert toast.evaluate("e=>{const s=getComputedStyle(document.getElementById('agentDisplay'));return s.visibility!=='hidden'&&s.opacity==='1'&&!document.getElementById('agentDisplay').hidden}")
    assert k.page.evaluate("!document.getElementById('screen').classList.contains('asleep')&&!document.body.classList.contains('quiet-dark')"),'schedule sleep is not awake=false / quiet'
    k.page.screenshot(path=str(OUT/'asleep-with-toast.png'),animations='disabled')
    assert not k.errors,k.errors;k.page.close()
    print('asleep at 22:30: face boxes hidden, toast visible, display not put to sleep/quiet PASS',flush=True)

def preview(browser,port):
    at(datetime(2026,12,21,8,59,40))
    evening=page('evening','Evening',toast_y=1196,now_y=1460);evening['containers']=[c for c in evening['containers'] if c['id']!='footer']
    stored=doc([home(),page('morning','Morning',toast_y=940),evening],windows=[{'page':'morning','start':'09:00','end':'10:00','days':[1]}])
    projection=doc([{**copy.deepcopy(evening),'id':'home'}])        # one page, rules disabled (spec 8.6)
    k=M.Kiosk(browser,port,1,[],face=('r1',stored));k.run(3000)
    assert state(k)['page']=='home'
    replies={'r1':{'tag':'r1','face':stored,'expires_in_ms':None},'p1':{'tag':'p1','face':projection,'expires_in_ms':45000}}
    k.page.unroute(M.FACE_RE);k.page.route(M.FACE_RE,lambda r:r.fulfill(json=replies[k.face[0]]))
    k.face=('p1',projection);k.run(2000)
    s=state(k);assert s['face']=='p1' and 'footer' not in s['boxes'],s
    assert k.page.evaluate("document.getElementById('clock').closest('[data-box=now]').getBoundingClientRect().y")==1460,'evening layout'
    k.run(20000);assert local(k)[:2]==[1,540],local(k)
    s=state(k);assert s['face']=='p1' and 'footer' not in s['boxes'],('rules ignored during the preview',s)
    k.run(26000)       # deadline 45 s after the fetch; the daemon still advertises p1 (spent: not re-applied)
    s=state(k);assert s['face']=='r1' and s['page']=='morning' and s['why']=='window',('restored at the CURRENT scheduled page',s)
    k.run(3000);assert state(k)['face']=='r1','a spent preview is not re-applied'
    assert not k.errors,k.errors;k.page.close()
    print('preview of a non-Home page ignores rules; expiry restores the stored face at Morning (scheduled now) PASS',flush=True)

def motion(browser,port):
    """Motion page: present -> the motion page fades in over fadeInMs; the sensor going unknown keeps the one hold
    from the last event, then the face falls back to Home over fadeOutMs."""
    at(datetime(2026,12,21,12,0,0))
    hello=page('hello','Hello',toast_y=1196,now_y=1460);hello['containers']=[c for c in hello['containers'] if c['id']!='footer']
    d=doc([home(),hello],motion={'page':'hello','holdS':10,'fadeInMs':800,'fadeOutMs':1500})
    k=M.Kiosk(browser,port,1,[],face=('r1',d),state={'presenceAge':2,'source':'camera'});k.run(3000)
    assert state(k)['page']=='home','no presenceStatus: unknown never triggers the motion page'
    k.state['presenceStatus']='fresh';durations=[]
    for _ in range(16):
        k.run(250);s=state(k)
        if s['ghosts']:durations.append(k.page.evaluate("getComputedStyle(document.querySelector('.face-ghost')).transitionDuration"))
        if s['page']=='hello' and not s['ghosts']:break
    s=state(k);assert s['page']=='hello' and s['why']=='motion',s
    assert durations and set(durations)=={'0.8s'},('fade in over fadeInMs',durations)
    k.state.pop('presenceStatus');k.run(3000);assert state(k)['page']=='hello','the hold runs on after the sensor goes unknown'
    durations=[];seen=[]
    for _ in range(40):
        k.run(250);s=state(k);seen.append(s['page'])
        if s['ghosts']:durations.append(k.page.evaluate("getComputedStyle(document.querySelector('.face-ghost')).transitionDuration"))
        if s['page']=='home' and not s['ghosts']:break
    assert state(k)['page']=='home' and seen.count('hello')<=4*10,('back to Home within the 10 s hold',seen)
    assert durations and set(durations)=={'1.5s'},('fade out over fadeOutMs',durations)
    assert not k.errors,k.errors;k.page.close()
    print('motion page: fade in 0.8 s on presence, one 10 s hold through unknown, fade out 1.5 s to Home PASS',flush=True)

def overflow(browser,port):
    """A page whose toast slot holds fewer toasts hides the overflow (still queued, TTL running) and dismisses nothing;
    the hidden toasts come back when the page with room returns."""
    at(datetime(2026,12,21,8,59,52))
    small=page('small','Small',toast_y=1196);next(c for c in small['containers'] if c['id']=='toasts')['apps'][0]['opts']['max']=1
    d=doc([home(),small],windows=[{'page':'small','start':'09:00','end':'09:01','days':[1]}])
    k=M.Kiosk(browser,port,1,[M.row(f't{i}','toast',body=f'Toast {i}') for i in (1,2,3)],face=('r1',d));dismiss=[]
    k.page.on('request',lambda r:dismiss.append(r.url) if '/api/display/dismiss' in r.url else None)
    count=lambda:k.page.locator('.display-window[data-window-placement=toast]').count()
    k.run(3000);assert state(k)['page']=='home' and count()==3,(state(k),count())
    k.run(6000);assert state(k)['page']=='small' and local(k)[1]==540,(state(k),local(k))
    assert count()==1,('overflow hidden on the small page',count())
    k.run(60000,step=1000);assert state(k)['page']=='home' and local(k)[1]==541,(state(k),local(k))
    assert count()==3,('hidden toasts come back with room',count())
    assert dismiss==[],('a page change never dismisses',dismiss)
    assert not k.errors,k.errors;k.page.close()
    print('toast overflow on a smaller page: hidden not dismissed, back with room PASS',flush=True)

def api3(browser,port):
    """An API3 platform: its proxy routes by path, so the ?schema=2 query is ignored and schema 1 arrives."""
    at(datetime(2026,12,21,9,41,0))
    k=M.Kiosk(browser,port,1,[M.row('t1','toast')],face=('r4',BASE));urls=[]
    k.page.on('request',lambda r:urls.append(r.url.split('/',3)[3]));k.face=('r5',BASE);k.settle()
    urls=['/'+u for u in urls if u.startswith('api/')]
    assert '/api/display?schema=2' in urls and '/api/face?schema=2' in urls,urls
    s=state(k);assert s['face']=='r5' and s['page']=='home' and s['why']=='home' and not s['asleep'],s
    assert lane(k,'.display-toast-lane')==[470,460,550,240]
    assert not k.errors,k.errors;k.page.close()
    print('API3 schema-1 delivery: one Home page, no rules, regions as today PASS',flush=True)

OUT=Path('/tmp/claude-1000/s/242846329742/scratchpad/face/pages')
if __name__=='__main__':
    OUT.mkdir(parents=True,exist_ok=True);server=M.serve();only=sys.argv[1] if len(sys.argv)>1 else None
    try:
        with sync_playwright()as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
            for name,fn in [('api3',api3),('motion',motion),('overflow',overflow),('fade',fade),('sleep',sleep),('preview',preview),('six',six)]:
                if only in (None,name):fn(browser,server.server_port)
            browser.close()
    finally:server.shutdown();server.server_close()
    print('face pages PASS')
