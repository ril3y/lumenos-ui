"""Face renderer browser checks (spec section 11, Track R). Local fixtures only; no device or network.

  python3 tests/face-parity-browser.py --capture DIR   record the parity baseline (run on the pre-face tree)
  python3 tests/face-parity-browser.py --baseline DIR  DEFAULT face == baseline at 0.85/1/1.25/1.5, then cycle-motion.json

A fake clock (Playwright page.clock) pins the time, so the clock, date, forecast days and card lifetimes are
identical between runs. Pixel diff: share of pixels whose max channel delta exceeds 24, per screenshot."""
import argparse,json,sys,time
import re
# The API4 bridge negotiates schema 2 on both requests (apps/display-bridge.js DISPLAY_URL/FACE_URL).
DISPLAY_RE=re.compile(r'/api/display(\?schema=2)?$');FACE_RE=re.compile(r'/api/face(\?schema=2)?$')
from datetime import datetime,timedelta
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1];FIX=ROOT/'tests/fixtures/face'
SCALES=[.85,1,1.25,1.5];NOW=datetime(2026,12,21,9,41,0);NOW_S=NOW.timestamp()
IDS=['clock','greeting','date','brief','weather','wxRange','forecast','tideWidget','logo','cards']
PARTS=['#weather .temp','#tideWidget svg','#tide','#tide-loc','.fc-day']
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
def conditions(ts):
    return {'ok':True,'ts':ts,'temperatureUnit':'F','weather':{'tempF':72,'desc':'Partly cloudy','forecast':[{'date':(NOW+timedelta(days=i)).strftime('%Y-%m-%d'),'hiF':78-i,'loF':61+i,'desc':['Partly cloudy','Clear','Overcast','Light rain','Mostly clear'][i]} for i in range(5)]},
            'tide':{'text':'Rising · High 9:59 PM','phase':.3,'loc':'Placida'}}
def row(id,placement,type='notify',body='Sample'):
    content={'text':body,'level':'info'}if type=='notify'else {'body':body}
    return {'publisher':'agent','revision':1,'remaining_ms':600000,'message':{'schema':1,'id':id,'type':type,'placement':placement,'size':'read','title':'Sample card','ttl_s':600,'content':content}}
SCENARIOS={'idle':[],'agent':[row('card','card','text','A sample card body that wraps over a couple of lines.'),row('t1','toast',body='First sample toast'),row('t2','toast',body='Second sample toast')],
           'stage':[row('stage','stage','text','A sample stage body.')],'greet':[],'immersive':[]}
STYLE={'immersive':'immersive'}   # settings.displayStyle per scenario (default: mirror)
def greet(k):
    """The wake greeting: the wordmark shows for 3.5 s after a sleep -> wake edge."""
    k.state['awake']=False;k.run(2500);k.state['awake']=True;k.run(2250)
class Kiosk:
    """One page with every feed mocked. state: dict fields for state.json; face: (tag, document) or None for an old image."""
    def __init__(s,browser,port,scale,entries=(),face=None,state=None,brief='Sea breeze after lunch; a calm, clear evening.',style=None):
        s.page=browser.new_page(viewport={'width':1080,'height':1920},timezone_id='America/New_York',locale='en-US');s.errors=[];s.face_requests=0
        s.page.emulate_media(reduced_motion='reduce');s.page.on('pageerror',lambda e:s.errors.append(str(e)))
        # Fake time must not outrun the mocked fetches (getJSON aborts after 4 s of page time): track them.
        s.pending=set();s.page.on('request',lambda r:s.pending.add(r))
        for ev in ('requestfinished','requestfailed'):s.page.on(ev,lambda r:s.pending.discard(r))
        s.page.clock.install(time=NOW);s.state={'scene':'day','awake':True,'auto':False,**(state or {})};s.face=face
        s.frame={'schema':1,'generation':'parity','seq':1,'entries':list(entries)};s.scale=scale;s.style=style
        def display(r):
            body={'display':s.frame,'settings':{'units':'F','textScale':s.scale,**({'displayStyle':s.style}if s.style else {})},'revision':1}
            if s.face:body['face_tag']=s.face[0]
            body.update(getattr(s,'extra',None)or {})   # voice-overlay-browser.py: indicator / voice feed fields
            r.fulfill(json=body)
        def face_route(r):
            s.face_requests+=1;r.fulfill(json={'tag':s.face[0],'face':s.face[1]}) if s.face else r.fulfill(status=404,json={'error':'not_found'})
        s.page.route(DISPLAY_RE,display);s.page.route(FACE_RE,face_route)
        s.elapsed=0;s.page.route('**/state.json?*',lambda r:r.fulfill(json={**s.state,'ts':NOW_S+s.elapsed/1000}))
        s.page.route('**/conditions.json?*',lambda r:r.fulfill(json=conditions(NOW_S)))
        s.page.route('**/brief.json?*',lambda r:r.fulfill(json={'ok':True,'text':brief}))
        s.page.route('**/cards.json?*',lambda r:r.fulfill(json={'cards':[]}))
        s.page.goto(f'http://127.0.0.1:{port}/?kiosk=1&input=native');s.page.evaluate('document.fonts.ready.then(()=>true)')
    def run(s,ms,step=250):
        for _ in range(max(1,ms//step)):
            s.page.clock.run_for(step);s.elapsed+=step;s.page.wait_for_timeout(10)
            for _ in range(200):
                if not s.pending:break
                s.page.wait_for_timeout(5)
    def settle(s):
        s.run(6000)  # boot polls, fonts, the 3.5 s wake greeting and its 700 ms fade
    def boxes(s):
        return s.page.evaluate('''([ids,parts])=>{const r=e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(v=>Math.round(v*10)/10)};
          const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
          const out={};for(const id of ids){const e=document.getElementById(id);out['#'+id]=vis(e)?r(e):null;}
          for(const q of parts)document.querySelectorAll(q).forEach((e,i)=>{out[q+'@'+i]=vis(e)?r(e):null;});
          for(const q of ['.display-placement-lane','.display-toast-lane','#stageClock','#stageTemp','#stageBar .weather'])for(const e of document.querySelectorAll(q))out[q]=vis(e)?r(e):null;
          return out}''',[IDS,PARTS])
def serve():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start();return server
def diff(a,b):
    from PIL import Image;import numpy as np
    x=np.asarray(Image.open(a).convert('RGB'),dtype=np.int16);y=np.asarray(Image.open(b).convert('RGB'),dtype=np.int16)
    if x.shape!=y.shape:return 1.0
    return float((np.abs(x-y).max(axis=2)>24).mean())
def load(name):return json.loads((FIX/name).read_text())

def capture(out,port,browser):
    out.mkdir(parents=True,exist_ok=True);boxes={}
    for scale in SCALES:
        for name,entries in SCENARIOS.items():
            k=Kiosk(browser,port,scale,entries,style=STYLE.get(name));k.settle()
            if name=='greet':greet(k)
            if entries:expect(k.page.locator('.display-window')).to_have_count(len(entries))
            k.page.screenshot(path=str(out/f'{name}-{scale}.png'),animations='disabled');boxes[f'{name}-{scale}']=k.boxes()
            assert not k.errors,k.errors;k.page.close();print('captured',name,scale,flush=True)
    (out/'boxes.json').write_text(json.dumps(boxes,indent=1,sort_keys=True))
    print(f'Baseline captured to {out}')

def parity(base,out,port,browser):
    """DEFAULT face (served, and absent for an old image) against the pre-face baseline. The immersive display style
    keeps today's layout for every face (the face parks), so a custom face there must match the baseline too."""
    ref=json.loads((base/'boxes.json').read_text());worst={};default=load('valid/default.json')
    for mode,face in [('served',('r1',default)),('old-image',None),('custom',('r7',load('valid/cycle-motion.json')))]:
        for scale in SCALES:
            for name,entries in SCENARIOS.items():
                if mode!='served'and name not in ('idle','immersive')or mode=='custom'and name!='immersive':continue
                k=Kiosk(browser,port,scale,entries,face=face,style=STYLE.get(name));k.settle()
                if name=='greet':greet(k)
                if entries:expect(k.page.locator('.display-window')).to_have_count(len(entries))
                faced=k.page.evaluate("[document.documentElement.hasAttribute('data-face'),document.querySelectorAll('.face-box').length]")
                assert faced==([False,0]if name=='immersive'else[True,faced[1]])and(name=='immersive'or faced[1]>0),('face applied only in mirror',name,faced)
                if name=='agent' and mode=='served':   # yield: the wordmark box sits inside the Main lane and fades out under a card
                    k.run(500);assert k.page.locator('[data-box=wordmark]').evaluate("e=>e.classList.contains('yield')&&getComputedStyle(e).visibility==='hidden'"),'wordmark box yields'
                shot=out/f'{mode}-{name}-{scale}.png';k.page.screenshot(path=str(shot),animations='disabled')
                got=k.boxes();want=ref[f'{name}-{scale}']
                if name=='stage':  # the placed #clock/#weather sit in the renderer-owned #stageBar for the Stage
                    assert k.page.evaluate("['clock','weather'].every(id=>document.getElementById(id).closest('#stageBar'))")
                    got['#clock']=got['#clock'][:2]+[want['#clock'][2]]+got['#clock'][3:]  # legacy span was stretched across .now; the glyphs match
                if mode=='custom':  # the layout parks, the owner's app options stay: a 24 h clock is wider, so the clock is compared by position
                    assert k.page.locator('#clock').inner_text()=='09:41';got['#clock']=got['#clock'][:2]+want['#clock'][2:]
                bad={key:(want[key],got.get(key))for key in want if not key.startswith('#stage') and (want[key] is None)!=(got.get(key) is None) or (want[key] and any(abs(a-b)>1 for a,b in zip(want[key],got[key])))}
                d=diff(base/f'{name}-{scale}.png',shot);worst[f'{mode}-{name}-{scale}']=d
                print(f'{mode} {name} {scale}: pixel diff {d*100:.3f}% box mismatches {len(bad)}',flush=True)
                assert not bad,(mode,name,scale,bad)
                assert d<0.005 or mode=='custom',(mode,name,scale,d)
                assert not k.errors,k.errors
                if mode!='old-image':assert k.face_requests==1,k.face_requests
                k.page.close()
    m=max(worst,key=worst.get);print(f'Parity PASS: max pixel diff {worst[m]*100:.3f}% ({m})');return worst

def cycle_motion(out,port,browser):
    doc=load('valid/cycle-motion.json');results={}
    for scale in [1,1.5]:
        k=Kiosk(browser,port,scale,[],face=('r7',doc),state={'presenceStatus':'fresh','presenceAge':2,'source':'camera'});p=k.page;k.settle()
        root=p.evaluate("[document.documentElement.getAttribute('data-face'),document.documentElement.style.getPropertyValue('--face-ink')]")
        assert root==['r7','#ffd9a0'],root
        # amber reaches the rendered widgets, not only the custom property
        ink=p.evaluate("['clock','date','weather'].map(id=>getComputedStyle(document.getElementById(id)).color)")
        assert ink==['rgb(255, 217, 160)','rgb(201, 162, 106)','rgb(201, 162, 106)'],ink
        clock=p.locator('#clock').bounding_box();assert abs(clock['x']-60)<=8 and abs(clock['y']-1440)<=2,clock
        assert p.locator('#clock').inner_text()=='09:41',p.locator('#clock').inner_text()     # format 24h
        assert p.locator('#logo').evaluate("e=>getComputedStyle(e).display==='none'||e.hidden"),'wordmark is placed nowhere: hidden'
        assert p.locator('#greeting').evaluate('e=>e.hidden'),'greeting is placed nowhere: hidden'
        assert p.locator('#faceTint').evaluate("e=>getComputedStyle(e).backgroundColor")=='rgba(26, 18, 8, 0.06)'
        # and it paints: an empty patch of the panel is the tint over black (26,18,8 x 0.06 ~ 2,1,0), not black
        from PIL import Image;import io
        px=Image.open(io.BytesIO(p.screenshot(clip={'x':1040,'y':400,'width':4,'height':4},animations='disabled'))).convert('RGB').getpixel((1,1))
        assert px[0]>=1 and px[0]>=px[2] and max(px)<=4,px
        # cycling: weather-now -> forecast -> tides every 5 s, opacity crossfade, inactive layers not composited
        active=lambda:p.evaluate("[...document.querySelectorAll('[data-box=glance] .face-app')].filter(e=>e.classList.contains('on')).map(e=>e.dataset.app)")
        hidden=lambda:p.evaluate("[...document.querySelectorAll('[data-box=glance] .face-app')].filter(e=>getComputedStyle(e).visibility==='hidden').map(e=>e.dataset.app)")
        for _ in range(6):   # from boot: layers never shown yet are not composited either
            vis=set(order:=['weather-now','forecast','tides'])-set(hidden());assert len(vis)<=2,('first dwell',vis);k.run(250)
        seen=[active()]
        for _ in range(3):k.run(5000);seen.append(active())
        order=['weather-now','forecast','tides'];assert all(len(x)==1 for x in seen),seen
        assert all(order[(order.index(seen[i][0])+1)%3]==seen[i+1][0] for i in range(3)),seen   # one step per 5 s dwell
        counts=set()
        for _ in range(20):   # through one whole dwell: the active layer plus at most the outgoing one are composited
            k.run(250);vis=set(order)-set(hidden());assert active()[0] in vis and len(vis)<=2,(active(),vis);counts.add(len(vis))
        assert 1 in counts,counts
        k.run(2000);p.screenshot(path=str(out/f'cycle-motion-{scale}.png'),animations='disabled')
        # presence: brief box fades out 3 s after presence goes absent (age > hold 30 s), in again in 1.5 s
        brief=p.locator('[data-box=brief]')
        assert brief.evaluate("e=>e.classList.contains('shown')&&getComputedStyle(e).opacity==='1'"),'present: shown'
        k.state['presenceAge']=45;k.run(3250)  # next 2 s state poll + next 1 s tick
        got=brief.evaluate("e=>[e.classList.contains('shown'),e.style.getPropertyValue('--fade-ms'),getComputedStyle(e).transitionDuration]")
        assert got==[False,'3000ms','3s'],got
        k.run(3500);assert brief.evaluate("e=>getComputedStyle(e).visibility")=='hidden','faded out: not composited'
        k.state['presenceAge']=1;k.run(3250)
        got=brief.evaluate("e=>[e.classList.contains('shown'),e.style.getPropertyValue('--fade-ms'),getComputedStyle(e).visibility]")
        assert got==[True,'1500ms','visible'],got
        k.state.pop('presenceStatus');k.state['presenceAge']=99;k.run(3250)
        assert brief.evaluate("e=>e.classList.contains('shown')"),'unknown presence shows (onUnknown show)'
        assert p.locator('[data-box=time]').evaluate("e=>e.classList.contains('shown')"),'always box'
        # toasts land in the moved toast rect (60,1196 960x240); Main takes the larger side (above it)
        k.frame['entries']=[row('card','card','text','Sample card body.'),row('t1','toast',body='Sample toast')];k.frame['seq']+=1;k.run(2000)
        expect(p.locator('.display-window')).to_have_count(2)
        lanes=k.boxes();toast=lanes['.display-toast-lane'];main=lanes['.display-placement-lane']
        assert toast and abs(toast[0]-60)<=1 and abs(toast[1]-1196)<=1 and abs(toast[2]-960)<=1 and abs(toast[3]-240)<=1,toast
        assert main and abs(main[1]-440)<=1 and abs(main[1]+main[3]-(1196-24))<=1,main
        tw=p.locator('.display-window[data-window-placement=toast]').bounding_box();assert tw['y']>=1195 and tw['y']+tw['height']<=1437,tw
        # yield: boxes intersecting the current Main lane fade; the glance box (y 60-360) is outside it
        assert p.locator('[data-box=glance]').evaluate("e=>!e.classList.contains('yield')")
        p.screenshot(path=str(out/f'cycle-motion-agent-{scale}.png'),animations='disabled')
        # a toast alone moves the Main lane: no foreground; then a Stage hides every box and shows the stage bar
        k.frame['entries']=[row('stage','stage','text','Stage body.')];k.frame['seq']+=1;k.run(2000)
        assert p.evaluate("[...document.querySelectorAll('.face-box')].every(e=>getComputedStyle(e).display==='none')"),'stage hides boxes'
        bar=p.locator('#stageBar');assert bar.is_visible();bb=bar.bounding_box();assert bb['y']==30 and bb['height']==140,bb
        assert '09:41' in bar.inner_text() and '72°F' in bar.inner_text(),bar.inner_text()
        assert p.evaluate("['clock','weather'].every(id=>document.getElementById(id).closest('#stageBar'))"),'placed widgets ride in the bar'
        k.frame['entries']=[];k.frame['seq']+=1;k.run(2000);assert not bar.is_visible()
        assert p.evaluate("document.getElementById('clock').closest('[data-box=time]')&&document.getElementById('weather').closest('[data-box=glance] [data-app=weather-now]')"),'and return'
        # cycling paused while asleep and restarts at the first app on wake
        k.run(5000);k.state['awake']=False;k.run(3250);before=active();k.run(10000);assert active()==before,'paused asleep'
        k.state['awake']=True;k.run(3250);assert active()==['weather-now'],active()
        assert not k.errors,k.errors;results[scale]=seen;p.close();print('cycle-motion',scale,'PASS',flush=True)
    # an invalid document renders DEFAULT; a transient fetch error keeps the last good face
    bad=json.loads(json.dumps(doc));bad['containers'][1]['x']=40
    k=Kiosk(browser,port,1,[],face=('r8',bad));k.settle()
    assert k.page.locator('[data-box=now]').count()==1 and k.page.locator('[data-box=glance]').count()==0,'invalid face falls back to DEFAULT'
    k.face=('r9',doc);k.run(2000);assert k.page.locator('[data-box=glance]').count()==1
    # a face with no clock and no weather: the Stage bar falls back to role-driven text from the store
    bare=json.loads(json.dumps(doc));bare['containers']=[c for c in bare['containers'] if c['id'] not in ('time','glance')]
    k.face=('r11',bare);k.run(2000);k.frame['entries']=[row('stage','stage','text','Stage body.')];k.frame['seq']+=1;k.run(2000)
    assert k.page.locator('#stageBar').inner_text().split()==['9:41','72°F'],k.page.locator('#stageBar').inner_text()
    k.frame['entries']=[];k.frame['seq']+=1;k.face=('r9',doc);k.run(2000);assert k.page.locator('[data-box=glance]').count()==1
    k.page.unroute(FACE_RE);k.page.route(FACE_RE,lambda r:r.fulfill(status=503,body='down'));k.face=('r10',doc);k.run(3000)
    assert k.page.locator('[data-box=glance]').count()==1,'last good face kept'
    assert not k.errors,k.errors;k.page.close()
    print('cycle-motion: cycling, presence fades, moved toasts and Main, Stage bar, fallback PASS')

def fit_and_layout(port,browser):
    """A fit that cannot measure (every box is display:none under a Stage) is finished when the Stage ends; and the
    display style switches the face off (immersive: today's header/footer) and back on (mirror) at runtime."""
    d=load('valid/default.json');next(c for c in d['containers'] if c['id']=='now')['h']=200
    k=Kiosk(browser,port,1,[],face=('r2',d));p=k.page;k.settle()
    apps="[...document.querySelectorAll('[data-box=now] .face-app')].filter(e=>!e.hidden).map(e=>e.dataset.app)"
    inside="(()=>{const b=document.querySelector('[data-box=now]').getBoundingClientRect();return [...document.querySelectorAll('[data-box=now] .face-app:not([hidden]) > *')].every(e=>e.getBoundingClientRect().bottom<=b.bottom+0.5)})()"
    assert p.evaluate(apps)==['clock'] and p.evaluate(inside),p.evaluate(apps)
    k.frame['entries']=[row('stage','stage','text','Stage body.')];k.frame['seq']+=1;k.run(2000)
    p.unroute('**/brief.json?*');p.route('**/brief.json?*',lambda r:r.fulfill(json={'ok':True,'text':'A changed brief during the stage.'}));k.run(65000)
    k.frame['entries']=[];k.frame['seq']+=1;k.run(3000)
    assert p.evaluate(apps)==['clock'] and p.evaluate(inside),('refit after the Stage',p.evaluate(apps))
    k.style='immersive';k.run(3000)
    got=p.evaluate("[document.documentElement.hasAttribute('data-face'),document.querySelectorAll('.face-box').length,!!document.getElementById('clock').closest('header .now'),!!document.getElementById('tideWidget').closest('#legacyFooter'),document.getElementById('legacyFooter').getClientRects().length>0]")
    assert got==[False,0,True,True,True],('immersive parks the face',got)
    k.style=None;k.run(3000)
    got=p.evaluate("[document.documentElement.getAttribute('data-face'),!!document.getElementById('clock').closest('[data-box=now]'),!!document.getElementById('tideWidget').closest('[data-box=footer]'),document.getElementById('legacyFooter').getClientRects().length]")
    assert got==['r2',True,True,0],('mirror rebuilds the face',got)
    assert p.evaluate(apps)==['clock'] and p.evaluate(inside)
    assert not k.errors,k.errors;p.close();print('fit after Stage, immersive park and mirror rebuild PASS')

def measure(out,port,browser):
    """I5: measured app sizes in the DEFAULT face at each scale (typical content), as a proposed catalog minH/minW.
    Height includes the app's own top margin (its gap in a stack); width is the widest node. Clock and wordmark do not scale."""
    table={}
    for scale in SCALES:
        k=Kiosk(browser,port,scale,[],face=('r1',load('valid/default.json')));k.settle()
        assert k.page.locator('[data-box=keep-clear]').count()==0,'keep-clear draws nothing'
        got=k.page.evaluate('''()=>Object.fromEntries([...document.querySelectorAll('.face-app')].map(l=>{
          const kids=[...l.children].filter(e=>e.getClientRects().length);if(!kids.length)return [l.dataset.app,null];
          const r=kids.map(e=>e.getBoundingClientRect()),m=parseFloat(getComputedStyle(kids[0]).marginTop)||0;
          return [l.dataset.app,{h:Math.ceil(Math.max(...r.map(x=>x.bottom))-Math.min(...r.map(x=>x.top))+m),w:Math.ceil(Math.max(...r.map(x=>x.width)))}]}))''')
        for app,v in got.items():table.setdefault(app,{})[str(scale).rstrip('0').rstrip('.') if scale!=1 else '1']=v
        k.page.close()
    (out/'measured-catalog.json').write_text(json.dumps(table,indent=1,sort_keys=True))
    print('measured (I5, DEFAULT face, typical content; null = dropped at that scale):');print(json.dumps(table,sort_keys=True))

def frame_times(port,browser):
    """GC600 budget evidence only (spec 9): rAF intervals with a crossfade and a presence fade active, host Chromium."""
    doc=load('valid/cycle-motion.json');doc['containers'][1]['cycle']['crossfadeMs']=2000
    k=Kiosk(browser,port,1,[],face=('r1',doc),state={'presenceStatus':'fresh','presenceAge':2,'source':'camera'});k.settle()
    k.page.clock.resume()
    v=k.page.evaluate('''()=>new Promise(done=>{const t=[];let last=0;const f=n=>{if(last)t.push(n-last);last=n;if(t.length<240)requestAnimationFrame(f);else done(t)};requestAnimationFrame(f)})''')
    v.sort();print(f'frame times (host, not GC600): median {v[len(v)//2]:.1f} ms p95 {v[int(len(v)*.95)]:.1f} ms max {v[-1]:.1f} ms');k.page.close()

if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--capture',type=Path);ap.add_argument('--baseline',type=Path)
    ap.add_argument('--out',type=Path,default=Path('/tmp/claude-1000/s/242846329742/scratchpad/face/R/run'))
    ap.add_argument('--only',choices=['parity','cycle']);a=ap.parse_args()
    server=serve()
    try:
        with sync_playwright()as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
            if a.capture:capture(a.capture,server.server_port,browser)
            else:
                a.out.mkdir(parents=True,exist_ok=True)
                if a.only!='cycle':
                    if not a.baseline:sys.exit('--baseline DIR is required for the parity pass')
                    parity(a.baseline,a.out,server.server_port,browser);measure(a.out,server.server_port,browser)
                if a.only!='parity':cycle_motion(a.out,server.server_port,browser);fit_and_layout(server.server_port,browser);frame_times(server.server_port,browser)
            browser.close()
    finally:server.shutdown();server.server_close()
