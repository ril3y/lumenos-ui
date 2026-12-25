"""Voice overlay in the real kiosk (mirror-notes/voice-first-class-contract.md sections 1 and 3). Local fixtures only.

  1. every state at 1080x1920 (armed glyph, wake, listening with speech, thinking with transcript, error, recording
     over an agent card, asleep): screenshots, plus geometry: the modal sits in the middle field (y 440-1440), the
     glyph in the bottom safe margin, and both paint above the agent card and toasts.
  2. ACK (contract 7.1): after a state change (fed by the light /api/display/indicator poll) the kiosk POSTs
     {indicator_seq, voice_seq, indicator, voice} with per-surface 'shown'|'cleared'|'hidden' for exactly that seq; the
     heartbeat keeps coming (<=1 s apart) while active; an older image (no voice fields) sends no ACKs. The 4 s error
     hold closing the modal turns the still-current error seq 'hidden' (never re-confirmed); a stale feed turns both
     'hidden'; a renderer that knows the panel is asleep confirms nothing.
  3. error closes by itself after 4 s; answered closes at once.

  python3 tests/voice-overlay-browser.py [OUTDIR]"""
import importlib.util,json,sys
from pathlib import Path
from playwright.sync_api import sync_playwright
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else Path('/tmp/claude-1000/s/242846329742/scratchpad/voice-overlay')
RID='0123456789abcdef'
def kiosk(browser,port,scale=1,entries=(),state=None):
    k=M.Kiosk(browser,port,scale,entries,state=state);k.acks=[]
    def ack(r):
        k.acks.append({**json.loads(r.request.post_data),'at':k.elapsed});r.fulfill(json={'ok':True})
    k.page.route('**/api/display/ack',ack)
    # The light feed (control /indicator via lumenos-web): only the voice fields, polled fast while voice is active.
    k.light=0
    def light(r):
        k.light+=1;x=getattr(k,'extra',None)
        r.fulfill(json=x) if x else r.fulfill(status=404,body='')
    k.page.route('**/api/display/indicator',light);return k
def feed(k,kind,iseq,vstate=None,vseq=0,**v):
    # Shaped like control's Indicator.feed(): both objects always present, voice state idle when nothing is on.
    k.extra={'indicator':{'kind':kind,'seq':iseq},'voice':{'state':vstate or 'idle','request_id':RID if vstate else None,'seq':vseq,'text':None,'level':None,**v}}
def box(k,q):
    b=k.page.locator(q).bounding_box();return b and [round(b['x']),round(b['y']),round(b['width']),round(b['height'])]
def on_top(k,q):
    """The element at the centre of q's box is q (or inside it): nothing paints over it."""
    # The layer is pointer-events:none (hit testing skips it), so lift that for the probe only.
    return k.page.evaluate("""q=>{const L=document.getElementById('voiceLayer'),e=document.querySelector(q),b=e.getBoundingClientRect();
      const all=[L,...L.querySelectorAll('*')];all.forEach(n=>n.style.pointerEvents='auto');
      const hit=document.elementsFromPoint(b.x+b.width/2,b.y+b.height/2);all.forEach(n=>n.style.pointerEvents='');
      return hit.length>0&&(e.contains(hit[0])||hit[0]===e)}""",q)
def shot(k,name):k.page.screenshot(path=str(OUT/f'{name}.png'),animations='disabled');print('  ',OUT/f'{name}.png',flush=True)

def states(browser,port):
    k=kiosk(browser,port);k.settle()
    feed(k,'mic-listening',1);k.run(1500);shot(k,'01-armed-glyph')
    g=box(k,'.voice-glyph');assert g and g[1]>=1860 and g[1]+g[3]<=1920 and abs(g[0]+g[2]/2-540)<=1,('glyph in the bottom margin',g)
    assert k.page.locator('.voice-modal').is_hidden()
    feed(k,'mic-recording',2,'wake',1);k.run(750);shot(k,'02-wake')
    m=box(k,'.voice-modal');assert m[1]>=440 and m[1]+m[3]<=1440 and m[0]==60 and m[2]==960,('modal in the middle field',m)
    assert k.page.locator('.voice-hint').inner_text()=='Say your request'
    # The meter keeps a short history while samples move, then settles: sample it after every push (a single
    # read after the last push can land on an almost settled meter).
    seen=[]
    for i,lv in enumerate([.3,.7,.95,.5,.8,.4]):
        feed(k,'mic-recording',2,'listening',2+i,level=lv);k.run(250)
        seen.append(k.page.evaluate("[...document.querySelectorAll('.voice-meter i')].map(i=>i.style.transform)"))
    shot(k,'03-listening-speech');assert k.page.locator('.voice-hint').is_hidden(),'hint gives way once speech is heard'
    assert any(len(set(scales))>2 for scales in seen),seen
    feed(k,'mic-listening',3,'thinking',9,text='What is on my calendar this afternoon, and do I need an umbrella?');k.run(750);shot(k,'04-thinking')
    assert k.page.locator('.voice-title').inner_text()=='Hermes is thinking'
    assert 'You said' in k.page.locator('.voice-transcript').inner_text()
    feed(k,'mic-listening',3,'error',10,text="Hermes didn't answer");k.run(750);shot(k,'05-error')
    assert k.page.locator('.voice-modal').is_visible();k.run(4250);assert k.page.locator('.voice-modal').is_hidden(),'error closes by itself after 4 s'
    err=[a for a in k.acks if a['voice_seq']==10];shown=[a for a in err if a['voice']=='shown']
    assert shown and err[-1]['voice']=='hidden',('error hold expiry: the same seq goes hidden',err)
    assert all(a['voice']=='hidden' for a in err if a['at']>shown[-1]['at']),('never re-confirmed after the hold',err)
    feed(k,'mic-listening',3,'answered',11);k.run(500);assert k.page.locator('.voice-modal').is_hidden()
    assert not k.errors,k.errors;k.page.close()
    print('states, geometry, speech hint, meter, thinking, error auto-close PASS',flush=True)

def over_cards(browser,port):
    entries=[M.row('card','card','text','Your answer arrives here as a normal agent card in the agents area.'),M.row('t1','toast',body='A toast that must not cover the mic')]
    for scale in (1,1.5):
        k=kiosk(browser,port,scale,entries);k.settle()
        feed(k,'mic-recording',1,'thinking',1,text='Turn on the porch lights');k.run(1000)
        shot(k,f'06-thinking-over-card-{scale}')
        assert on_top(k,'.voice-glyph') and on_top(k,'.voice-title'),'voice paints above agent content'
        feed(k,'mic-listening',2,'answered',2);k.run(1000);shot(k,f'07-answered-card-{scale}')
        assert k.page.locator('.voice-modal').is_hidden() and k.page.locator('.display-window').count()==2
        assert on_top(k,'.voice-glyph');assert not k.errors,k.errors;k.page.close()
    k=kiosk(browser,port,1,state={'awake':False});k.settle();feed(k,'mic-listening',1);k.run(1500);shot(k,'08-asleep-glyph')
    assert k.page.locator('.voice-glyph').is_visible() and on_top(k,'.voice-glyph'),'the sleep fade never hides the glyph'
    mine=[a for a in k.acks if a['indicator_seq']==1];assert mine and all(a['indicator']=='hidden' and a['voice']=='hidden' for a in mine),('asleep: nothing confirmed',mine)
    assert not k.errors,k.errors;k.page.close()
    print('above cards/toasts at 1 and 1.5, answered leaves the card, asleep keeps the glyph PASS',flush=True)

def acks(browser,port):
    k=kiosk(browser,port);k.settle();assert k.acks==[],('older image: no voice fields, no ACK traffic',k.acks)
    feed(k,'mic-listening',7);k.run(2000);first=[a for a in k.acks if a['indicator_seq']==7]
    assert first and (first[0]['indicator'],first[0]['voice'],first[0]['voice_seq'])==('shown','cleared',0),k.acks
    assert all(set(a)=={'indicator_seq','voice_seq','indicator','voice','at'} for a in k.acks),('exact ACK body',k.acks)
    assert k.light>0,'armed: the light indicator feed is polled'
    feed(k,'mic-recording',8,'wake',3);start=k.elapsed;k.run(1000)
    wake=[a for a in k.acks if a['voice_seq']==3];assert wake and wake[0]['indicator_seq']==8 and (wake[0]['indicator'],wake[0]['voice'])==('shown','shown'),k.acks
    assert wake[0]['at']-start<=750,('wake drawn and ACKed well inside control 1.5 s wait',wake[0]['at']-start)
    k.run(4000);beats=[a['at'] for a in k.acks if a['voice_seq']==3]
    # 'at' is the virtual clock, advanced in 250 ms steps while the POST is routed in real time, so one ACK can be
    # recorded a step late; the exact <=1 s cadence is checked on a fake clock in voice.test.js.
    assert len(beats)>=4 and all(b-a<=1000+250 for a,b in zip(beats,beats[1:])),('<=1 s heartbeat while active',beats)
    # Stale feed: both polls fail; after 10 s the modal closes and nothing is confirmed any more.
    k.extra=None;k.page.unroute(M.DISPLAY_RE);k.page.route(M.DISPLAY_RE,lambda r:r.fulfill(status=503,body=''));mark=k.elapsed;k.run(11500)
    late=[a for a in k.acks if a['at']>mark+10300];assert late,k.acks
    assert all((a['indicator'],a['voice'])==('hidden','hidden') for a in late),('stale feed: hidden',late)
    assert k.page.locator('.voice-modal').is_hidden()
    assert not k.errors,k.errors;k.page.close()
    print('ACK after paint for the exact seq, wake ACK within',wake[0]['at']-start,'ms, 1 s heartbeat PASS',flush=True)

if __name__=='__main__':
    OUT.mkdir(parents=True,exist_ok=True);server=M.serve()
    try:
        with sync_playwright()as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
            only=sys.argv[2] if len(sys.argv)>2 else None
            for fn in (states,over_cards,acks):
                if only in (None,fn.__name__):fn(browser,server.server_port)
            browser.close()
    finally:server.shutdown();server.server_close()
    print('voice overlay PASS')
