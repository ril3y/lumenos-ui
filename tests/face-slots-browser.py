"""Face system slots in the real kiosk (code-lulu review face-editor-8ef5229, P2 x2). Local fixtures only.

  1. Main is never cropped to dodge a toast: at every owner text scale, with maximum admitted titles and bodies,
     Main at its minimum size (600x480) beside minimum and maximum toast rects placed above, across and below it,
     the card body keeps at least two readable body lines (clientHeight > 0 and >= 2 line-heights), the Main lane
     is never shorter than the 480 canvas px slot minimum, and display.js CARD_MIN covers the measured need.
  2. Slot z reaches the glass: Main z20 over toast z0 puts the card on top at the overlap (elementsFromPoint);
     toast z above Main z puts the toast on top; ties go to array order; the Stage bar stays above both.
  3. code-lulu's renderer-replay.py cases (toast y 704 and 600 under Main 60,440 960x480 z20)."""
import copy,importlib.util,json,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
SCALES=[.85,1,1.25,1.5]
BASE=json.loads((HERE/'fixtures/face/valid/default.json').read_text())
def face(main,toast,main_first=True):
    d=copy.deepcopy(BASE);m=copy.deepcopy(next(c for c in d['containers'] if c['apps'][0]['app']=='agent-main'));t=copy.deepcopy(next(c for c in d['containers'] if c['apps'][0]['app']=='toasts'))
    m.update(main);t.update(toast);d['containers']=[m,t]if main_first else[t,m];return d
def maximum(id,type,size):
    content={'body':'W'*8192}if type=='text'else {'items':[{'title':'W'*160,'subtitle':'W'*512}for _ in range(20)]}
    r=M.row(id,'card',type);r['message'].update(title='W'*120,size=size,content=content);return r
def toast(i):r=M.row(f't{i}','toast');r['message']['content']['text']='W'*512;return r
PROBE='''()=>{const box=e=>{const r=e.getBoundingClientRect();return {y:r.y,h:r.height,bottom:r.bottom,x:r.x,w:r.width}};
  const lane=document.querySelector('.display-placement-lane'),card=document.querySelector('[data-window-placement=card]');
  const body=card.querySelector('.display-body'),list=card.querySelector('.display-list');
  const lh=body?parseFloat(getComputedStyle(body).lineHeight):0;
  const items=[...card.querySelectorAll('.display-list-item')].map(box);
  return {lane:box(lane),card:box(card),title:box(card.querySelector('.display-head')),
    body:body?{...box(body),client:body.clientHeight,scroll:body.scrollHeight,lh}:null,
    list:list?{...box(list),client:list.clientHeight}:null,firstItem:items[0]||null,
    z:[...document.querySelectorAll('.display-placement-lane,.display-toast-lane')].map(e=>getComputedStyle(e).zIndex)}}'''
MAINS=[{'x':60,'y':440,'w':600,'h':480},{'x':420,'y':1380,'w':600,'h':480},{'x':60,'y':440,'w':960,'h':480}]
def toasts_for(m):
    """Minimum (480x120) and maximum (960x480) toast rects at Main's top, across its middle and at its bottom."""
    out=[]
    for w,h in [(480,120),(960,480)]:
        x=60 if w==960 else m['x']
        for y in [m['y'],m['y']+(m['h']-h)//2,m['y']+m['h']-h]:out.append({'x':x,'y':y,'w':w,'h':h})
    return out
def minimum_main(browser,port):
    n=0;need={}
    for scale in SCALES:
        for m in MAINS:
            for t in toasts_for(m):
                for type,size in [('text','glance'),('text','read'),('list','read')]:
                    d=face({**m,'z':0},{**t,'z':3})
                    k=M.Kiosk(browser,port,scale,[maximum('main',type,size),toast(1),toast(2),toast(3)],face=('r1',d));k.run(3000)
                    expect(k.page.locator('[data-window-placement=card]')).to_have_count(1)
                    applied(k);r=k.page.evaluate(PROBE);ctx=(scale,m,t,type,size,r)
                    assert r['lane']['h']>=480-0.5,('Main cropped below its 480 slot minimum',ctx)
                    assert r['card']['h']>0 and r['card']['bottom']<=r['lane']['bottom']+0.5,ctx
                    if type=='text':
                        b=r['body'];assert b['client']>0,('body clientHeight 0',ctx)
                        assert b['client']>=2*b['lh']-1,('fewer than two readable body lines',ctx)
                        need[scale]=max(need.get(scale,0),(b['y']-r['card']['y'])+2*b['lh']+(r['card']['bottom']-b['bottom']))
                    else:
                        assert r['list']['client']>0 and r['firstItem'] and r['firstItem']['bottom']<=r['card']['bottom']+0.5,('no whole list item',ctx)
                    assert not k.errors,k.errors;k.page.close();n+=1
    k=M.Kiosk(browser,port,1,[],face=('r1',BASE));card_min=k.page.evaluate("import('/apps/display.js').then(m=>m.CARD_MIN)");k.page.close()
    print('measured card need (canvas px):',{s:round(v,1) for s,v in need.items()},'CARD_MIN:',card_min,flush=True)
    for scale in SCALES:assert card_min[str(scale).rstrip('0').rstrip('.') if scale!=1 else '1']>=need[scale]-0.5,('CARD_MIN below the measured need',scale,need[scale],card_min)
    print('minimum Main: %d cases (4 scales x 3 Main rects x 6 toast rects x text glance/read + list); measured card need %s; CARD_MIN %s PASS'%(n,{s:round(v) for s,v in need.items()},card_min),flush=True)
def applied(k):assert k.page.evaluate("document.documentElement.getAttribute('data-face')")=='r1','face refused: DEFAULT shown'
def top_at(k,x,y):return k.page.evaluate('([x,y])=>document.elementsFromPoint(x,y).map(e=>e.closest("[data-window-placement]")?.getAttribute("data-window-placement")||(e.closest("#stageBar,.stage-bar,header")?"system":null)).filter(Boolean)',[x,y])
def z_order(browser,port):
    cases=[({'z':20},{'z':0},True,'card'),({'z':0},{'z':20},True,'toast'),({'z':5},{'z':5},True,'toast'),({'z':5},{'z':5},False,'card')]
    for mz,tz,main_first,want in cases:
        d=face({'x':60,'y':440,'w':960,'h':480,**mz},{'x':60,'y':600,'w':480,'h':120,**tz},main_first)
        k=M.Kiosk(browser,port,1,[M.row('card','card','text','W'*600),M.row('t1','toast')],face=('r1',d));k.run(3000)
        applied(k);got=top_at(k,100,630);assert got and got[0]==want,(mz,tz,main_first,got)
        assert not k.errors,k.errors;k.page.close()
    # Stage indicators stay above both lanes: a toast dragged up under the Stage bar does not cover it.
    d=face({'x':60,'y':440,'w':960,'h':480,'z':0},{'x':540,'y':60,'w':480,'h':120,'z':20})
    k=M.Kiosk(browser,port,1,[M.row('stage','stage','text','Stage body.'),M.row('t1','toast','notify','W'*80)],face=('r1',d));k.run(3000)
    applied(k);bar=k.page.locator('#stageBar');assert bar.is_visible();bb=bar.bounding_box();tw=k.page.locator('[data-window-placement=toast]').bounding_box()
    x=max(bb['x'],tw['x'])+10;y=max(bb['y'],tw['y'])+10;assert y<bb['y']+bb['height'] and y<tw['y']+tw['height'],(bb,tw)
    got=top_at(k,x,y);assert got and got[0]=='system',('Stage bar must stay above the toast lane',got)
    assert not k.errors,k.errors;k.page.close()
    print('slot z: Main z20 over toast z0, toast over Main, array-order ties, Stage bar above both PASS',flush=True)
def renderer_replay(browser,port):
    d=face({'x':60,'y':440,'w':960,'h':480,'z':20},{'x':60,'y':704,'w':480,'h':120,'z':0});d['theme']['preset']='amber'
    message=M.row('maximum','card','text','W'*8192);message['message']['title']='W'*120;message['message']['size']='glance'
    for y in [704,600]:
        dd=copy.deepcopy(d);dd['containers'][1]['y']=y
        k=M.Kiosk(M_browser[0],port,1.5,[message,M.row('notice','toast')],face=('r1',dd));k.settle()
        applied(k);r=k.page.evaluate(PROBE);top=top_at(k,100,630)
        assert r['lane']['y']==440 and r['lane']['h']==480,('replay lane',y,r)
        assert r['body']['client']>0 and r['body']['client']>=2*r['body']['lh']-1,('replay body',y,r)
        assert r['z']==['2','1'],('replay z',y,r['z'])
        assert top and top[0]=='card',('replay top at overlap',y,top)
        assert not k.errors,k.errors;k.page.close()
    print('renderer-replay (toast y 704 and 600, XL, maximum title/body): lane 440/480, body readable, card on top PASS',flush=True)
M_browser=[None]
if __name__=='__main__':
    server=M.serve()
    try:
        with sync_playwright()as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox']);M_browser[0]=browser
            only=sys.argv[1] if len(sys.argv)>1 else None
            if only in (None,'replay'):renderer_replay(browser,server.server_port)
            if only in (None,'z'):z_order(browser,server.server_port)
            if only in (None,'min'):minimum_main(browser,server.server_port)
            browser.close()
    finally:server.shutdown();server.server_close()
    print('face slots PASS')
