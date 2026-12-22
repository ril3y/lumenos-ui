"""Footer data-fit ladder, measured in the real kiosk (Chromium, local fixtures only; no device or network).

The renderer (apps/face.js fit) compacts a box holding the forecast and/or tides through the data-fit ladder
(apps/idle.css levels 1-7) BEFORE it drops trailing apps; the owner editor (core site/face-model.js fit) predicts
that from catalog.json "ladder". This script measures both halves of that contract:

  ladder  per text scale and level: the forecast height, the tide curve block, the tide text line and how many
          lines the tide text takes at every box width 400-960 (with and without the station name)
  cases   for a grid of boxes (stack and cycle; forecast+tides, tides+forecast, flat tides, tides alone; widths
          960/600/400; heights from the catalog minimum to 460 in 8 px steps plus each fit edge) and every scale:
          the level the renderer settles on, the apps it drops and whether the rest still overflows

  python3 tests/face-footer-fit-browser.py           re-measure; assert fixtures/face/footer-fit.json and the
                                                     catalog ladder are still exactly what the renderer does
  python3 tests/face-footer-fit-browser.py --write   regenerate fixtures/face/footer-fit.json (copy it, and the
                                                     ladder into catalog.json, to core: core is the source of truth)

Content is the parity harness's (face-parity-browser.py conditions(): 5 days, tide "Rising · High 9:59 PM" at
"Placida"); the tide text wraps by width, so a much longer tide string on the glass can need more lines."""
import argparse,copy,importlib.util,json,sys
from pathlib import Path
from playwright.sync_api import sync_playwright
HERE=Path(__file__).resolve().parent;FIX=HERE/'fixtures/face'
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
SCALES=[.85,1,1.25,1.5];LEVELS=8;KEY=lambda s:str(s).rstrip('0').rstrip('.') if s!=1 else '1'
BASE=json.loads((FIX/'valid/default.json').read_text());CATALOG=json.loads((FIX/'catalog.json').read_text())
FC=lambda days=5:{'app':'forecast','opts':{'days':days}};TD=lambda curve=True:{'app':'tides','opts':{'showCurve':curve}}
# (mode, width, apps): heights run from the catalog minimum at 1.5 of the first app (the face_too_small floor) to 460.
GRID=[('stack',960,[FC(),TD()]),('stack',600,[FC(),TD()]),('stack',400,[FC(3),TD()]),('stack',960,[TD(),FC()]),
      ('stack',960,[FC(),TD(False)]),('stack',600,[TD()]),('stack',400,[TD()]),('cycle',960,[FC(),TD()])]
MAX_H=460

def face(mode,w,h,apps):
    d=copy.deepcopy(BASE);d['containers']=[c for c in d['containers'] if c['id'] in ('main','toasts','footer')]
    f=next(c for c in d['containers'] if c['id']=='footer')
    f.update(x=60,y=1860-h,w=w,h=h,mode=mode,apps=copy.deepcopy(apps),cycle={'dwellS':600,'crossfadeMs':0}if mode=='cycle'else None);return d
class Page:
    def __init__(s,browser,port):
        s.k=M.Kiosk(browser,port,1,[],face=('r1',face('stack',960,420,[FC(),TD()])));s.n=1
        # Conditions stay fresh for the whole run (the grid runs ~40 min of page time; stale conditions empty the footer).
        s.k.page.unroute('**/conditions.json?*');s.k.page.route('**/conditions.json?*',lambda r:r.fulfill(json=M.conditions(M.NOW_S+s.k.elapsed/1000)))
        s.k.settle()
    def show(s,doc):
        s.n+=1;tag=f'r{s.n}';s.k.face=(tag,doc)
        for _ in range(40):
            if s.k.page.evaluate("document.documentElement.getAttribute('data-face')")==tag:break
            s.k.run(250)
        else:raise AssertionError(('face refused: DEFAULT shown',doc['containers'][-1]))
        s.k.run(1500)   # the next state poll renders the forecast at the face's day count and refits
        live=s.k.page.evaluate("[document.getElementById('tideWidget').textContent,document.getElementById('forecast').children.length]")
        assert live[0].startswith('Rising') and live[1]>=3,('footer content is not live',live)
    def scale(s,v):
        s.k.scale=v
        for _ in range(40):
            if s.k.page.evaluate("document.documentElement.getAttribute('data-text-scale')")==KEY(v):break
            s.k.run(250)
        else:raise AssertionError(('text scale not applied',v))
        s.k.run(1500)

LADDER_JS='''()=>{const b=document.querySelector('[data-box=footer]'),q=s=>b.querySelector(s),h=e=>e.getBoundingClientRect().height;
  const at=L=>{L?b.setAttribute('data-fit',String(L)):b.removeAttribute('data-fit');};
  const lv=[];for(let L=0;L<8;L++){at(L);const fc=q('#forecast'),svg=q('#tideWidget svg'),text=q('#tideWidget > div'),st=q('#tideWidget small');
    const days=[...fc.children].filter(e=>e.getClientRects().length).length,icon=q('.fc-icon'),low=q('.fc-low');
    lv.push({forecast:h(fc),curve:h(svg)+parseFloat(getComputedStyle(svg).marginBottom),gap:parseFloat(getComputedStyle(b).rowGap),days,
      icons:icon.getClientRects().length>0,lows:low.getClientRects().length>0,station:st.getClientRects().length>0,
      oneLine:getComputedStyle(text).webkitLineClamp==='1',tide:h(q('#tideWidget')),text:h(text)});}
  at(7);const line=h(q('#tideWidget > div'));const lines={station:[],bare:[]};const w0=b.style.getPropertyValue('--bw');
  for(const [mode,L] of [['station',0],['bare',5]]){at(L);let last=null;
    for(let w=400;w<=960;w++){b.style.setProperty('--bw',String(w));const n=Math.round(h(q('#tideWidget > div'))/line);
      if(n!==last){lines[mode].push([w,n]);last=n;}}}
  b.style.setProperty('--bw',w0);at(0);return {levels:lv,line,lines}}'''
RESULT_JS='''()=>{const b=document.querySelector('[data-box=footer]'),r=b.getBoundingClientRect();
  const fits=[...b.querySelectorAll('.face-app:not([hidden]) > *')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect()).every(p=>p.top>=r.top-0.5&&p.bottom<=r.bottom+0.5);
  return {level:Number(b.getAttribute('data-fit')||0),dropped:[...b.querySelectorAll('.face-app[data-drop]')].map(l=>l.dataset.app),overflow:!fits}}'''
r64=lambda v:round(v*64)/64

def ladder(page):
    """The ladder as catalog data. Per-level flags are scale-independent (checked); heights are canvas px at each scale."""
    out={'apps':['forecast','tides'],'gap':None,'days':None,'icons':None,'lows':None,'station':None,'oneLine':None,'curve':None,
         'forecast':{},'tideLine':{},'tideLines':{}}
    for s in SCALES:
        page.scale(s);page.show(face('stack',960,MAX_H,[FC(),TD()]));m=page.k.page.evaluate(LADDER_JS);lv=m['levels']
        flags={k:[(r64(x[k])if isinstance(x[k],float)else x[k])for x in lv]for k in ('gap','days','icons','lows','station','oneLine','curve')}
        for k,v in flags.items():
            assert out[k] in (None,v),('ladder flag differs by scale',k,s,out[k],v);out[k]=v
        out['forecast'][KEY(s)]=[r64(x['forecast'])for x in lv];out['tideLine'][KEY(s)]=r64(m['line']);out['tideLines'][KEY(s)]=m['lines']
        for L,x in enumerate(lv):   # the tide is its curve block plus its text lines (960 wide: one line; clamped from oneLine)
            assert abs(x['tide']-(x['curve']+m['line']))<0.02,('tide height model',s,L,x,m['line'])
    return out

def tide_lines(lad,s,w,L):
    if lad['oneLine'][L]:return 1
    runs=lad['tideLines'][KEY(s)]['station'if lad['station'][L]else 'bare'];return [n for w0,n in runs if w0<=w][-1]
def heights(lad,s,w,apps):
    """Edge heights to probe: where each level's total need crosses an integer box height (fit has a 0.5 px slack)."""
    out=set()
    for L in range(LEVELS):
        hs=[lad['forecast'][KEY(s)][L]if a['app']=='forecast'else lad['curve'][L]*a['opts']['showCurve']+tide_lines(lad,s,w,L)*lad['tideLine'][KEY(s)]for a in apps]
        for need in (sum(hs)+lad['gap'][L]*(len(hs)-1),max(hs)):
            e=int(need+0.5);out|={e,e+1}
    return out

def cases(page,lad):
    out=[]
    for mode,w,apps in GRID:
        lo=CATALOG['apps'][apps[0]['app']]['minH']['1.5']if mode=='stack'else max(CATALOG['apps'][a['app']]['minH']['1.5']for a in apps)
        for s in SCALES:
            page.scale(s);hs=sorted({h for h in range(lo,MAX_H+1,8)}|{h for h in heights(lad,s,w,apps)if lo<=h<=MAX_H})
            rows=[]
            for h in hs:
                page.show(face(mode,w,h,apps));r=page.k.page.evaluate(RESULT_JS);rows.append([h,r['level'],r['dropped'],r['overflow']])
            out.append({'mode':mode,'w':w,'apps':apps,'scale':s,'results':rows});print(mode,w,[a['app']for a in apps],s,len(rows),'heights',flush=True)
    return out

def dump(doc):
    """One case group per line so the fixture diffs well."""
    head={k:v for k,v in doc.items()if k!='cases'}
    return '{\n'+',\n'.join(f' {json.dumps(k)}: {json.dumps(v,separators=(",",":"))}'for k,v in head.items())+',\n "cases": [\n'+',\n'.join('  '+json.dumps(c,separators=(',',':'))for c in doc['cases'])+'\n ]\n}\n'

ABOUT=('Renderer footer fit, measured by tests/face-footer-fit-browser.py in Chromium (parity-harness content: 5 days, '
       'tide "Rising · High 9:59 PM" at "Placida"). ladder: catalog.json "ladder" (must be equal). cases: per box and text '
       'scale, results are [h, data-fit level, dropped apps, overflow after fit].')
if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--write',action='store_true');a=ap.parse_args()
    server=M.serve()
    try:
        with sync_playwright()as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
            page=Page(browser,server.server_port);lad=ladder(page);got={'about':ABOUT,'ladder':lad,'cases':cases(page,lad)}
            assert not page.k.errors,page.k.errors;browser.close()
    finally:server.shutdown();server.server_close()
    text=dump(got);n=sum(len(c['results'])for c in got['cases'])
    if a.write:(FIX/'footer-fit.json').write_text(text);print(f'wrote {FIX/"footer-fit.json"}: {len(got["cases"])} groups, {n} boxes');sys.exit(0)
    want=json.loads((FIX/'footer-fit.json').read_text())
    assert CATALOG.get('ladder')==got['ladder'],('catalog.json ladder is not what the renderer measures',CATALOG.get('ladder'),got['ladder'])
    assert want['ladder']==got['ladder'],'footer-fit.json ladder is stale: rerun with --write'
    bad=[(c['mode'],c['w'],[x['app']for x in c['apps']],c['scale'],r,o)for c,d in zip(got['cases'],want['cases'])for r,o in zip(c['results'],d['results'])if r!=o]
    assert [(c['mode'],c['w'],c['apps'],c['scale'],[r[0]for r in c['results']])for c in got['cases']]==[(c['mode'],c['w'],c['apps'],c['scale'],[r[0]for r in c['results']])for c in want['cases']],'grid changed: rerun with --write'
    assert not bad,('renderer no longer matches footer-fit.json (got, fixture)',bad[:20])
    print(f'footer fit: catalog ladder == measured; {n} boxes ({len(got["cases"])} groups x 4 scales) match footer-fit.json PASS')
