"""Admitted display images in the real kiosk (media-v1). Local fixtures only.

  1. control says images are available and an image card arrives: the <img> loads from the fixed same-origin
     /api/display/assets/{m_<32hex>} and is drawn inside the card at 1080x1920 (screenshot).
  2. images unavailable (absent/false display.assets, or a failed poll): no <img>, the caption stands in.
  3. a 404 from the proxy: caption fallback, no broken-image glyph.
  4. renderer support evidence: a fresh capability_challenge is echoed to /api/display/capabilities with
     supports {image_v1, gallery_v1}; no challenge, no POST.
  python3 tests/media-image-browser.py [OUTDIR]"""
import importlib.util,io,json,sys
from pathlib import Path
from PIL import Image,ImageDraw
from playwright.sync_api import sync_playwright
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else Path('/tmp/claude-1000/s/242846329742/scratchpad/media-image')
A1='m_'+'1'*32;A404='m_'+'4'*32

def webp():
    im=Image.new('RGB',(960,640),(8,30,40));d=ImageDraw.Draw(im)
    for i in range(0,960,40):d.line([(i,640),(i+320,0)],fill=(40,120,140),width=6)
    d.ellipse((600,80,780,260),fill=(240,200,120))
    b=io.BytesIO();im.save(b,'WEBP',quality=85);return b.getvalue()
WEBP=webp()

def card(asset,caption='Harbor at dawn'):
    return {'publisher':'hermes','revision':1,'remaining_ms':90000,'message':{'schema':1,'id':'pic','type':'image','title':'Photo',
            'placement':'card','content':{'asset_id':asset,'caption':caption,'fit':'contain'}}}

def kiosk(browser,port,entries,assets,challenge=None):
    k=M.Kiosk(browser,port,1,entries);k.posts=[];k.asked=[]
    k.extra={'assets':assets,**({'capability_challenge':challenge} if challenge else {})}
    def asset(r):
        aid=r.request.url.rsplit('/',1)[1];k.asked.append(aid)
        r.fulfill(status=200,body=WEBP,headers={'Content-Type':'image/webp'}) if aid==A1 else r.fulfill(status=404,body='')
    def caps(r):k.posts.append(json.loads(r.request.post_data));r.fulfill(json={'status':'registered'})
    k.page.route('**/api/display/assets/*',asset);k.page.route('**/api/display/capabilities',caps)
    return k
def shot(k,name):k.page.screenshot(path=str(OUT/f'{name}.png'),animations='disabled');print('  ',OUT/f'{name}.png',flush=True)
def img(k):
    return k.page.evaluate("()=>{const i=document.querySelector('.display-image');if(!i)return null;const b=i.getBoundingClientRect();return {src:i.getAttribute('src'),w:i.naturalWidth,box:[b.x,b.y,b.width,b.height].map(Math.round),hidden:i.hidden}}")

def available(browser,port):
    k=kiosk(browser,port,[card(A1)],{'schema':1,'images':True,'galleries':True},{'schema':1,'id':'c'*32,'expires_in_ms':2500})
    k.settle();shot(k,'01-image-card')
    i=img(k);assert i and i['src']=='/api/display/assets/'+A1 and i['w']==960 and not i['hidden'],i
    x,y,w,h=i['box'];assert 0<=x and x+w<=1080 and 400<=y and y+h<=1460,('inside the middle field',i)
    assert A1 in k.asked
    assert k.posts and k.posts[0]['challenge']=='c'*32 and k.posts[0]['supports']=={'image_v1':True,'gallery_v1':True,'clock_v1':True},k.posts
    assert len(k.posts)==1,'one echo per challenge'
    assert not k.errors,k.errors

def unavailable(browser,port):
    for assets in (None,{'schema':1,'images':False,'galleries':False},{'schema':2,'images':True,'galleries':True}):
        k=kiosk(browser,port,[card(A1)],assets);k.settle()
        assert img(k) is None,('no image without availability',assets)
        assert 'Harbor at dawn' in k.page.locator('.display-window').inner_text(),assets
        assert not k.asked and not k.posts,(k.asked,k.posts)
        k.page.close()
    shot_k=kiosk(browser,port,[card(A1)],None);shot_k.settle();shot(shot_k,'02-image-unavailable-caption')

def missing(browser,port):
    k=kiosk(browser,port,[card(A404,'Sunset over the bay')],{'schema':1,'images':True,'galleries':True});k.settle()
    i=img(k);assert i and i['hidden'],('a failed load hides the broken image',i)
    assert 'Sunset over the bay' in k.page.locator('.display-window').inner_text()
    shot(k,'03-image-404');assert not k.errors,k.errors

def main():
    OUT.mkdir(parents=True,exist_ok=True);server=M.serve();port=server.server_address[1]
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        for t in (available,unavailable,missing):
            print(t.__name__,flush=True);t(b,port)
        b.close()
    server.shutdown();print('PASS')
if __name__=='__main__':main()
