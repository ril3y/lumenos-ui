"""Clock surfaces in the real kiosk (clock contract v1). Local fixtures only.

  1. next-alarm glyph + two timers (one running, one paused) at 1080x1920: screenshot; the glyph sits in the bottom
     safe margin left of centre, the timers panel below the middle field; the running timer counts down.
  2. ringing alarm over an agent card: the protected alert covers the middle field, paints above the card, says what
     stops it; the kiosk POSTs /api/display/clock-ack {schema, boot_id, generation, ring_id, revision, shown:true} for
     exactly that ring and keeps re-sending about once a second.
  3. the clock's heartbeat goes stale while ringing: "Alarm service not responding", ACKs turn shown:false.
  4. an older control (no clock field): nothing drawn, no ACKs.

  python3 tests/clock-overlay-browser.py [OUTDIR]"""
import importlib.util,json,sys
from pathlib import Path
from playwright.sync_api import sync_playwright
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('face_browser',HERE/'face-parity-browser.py');M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else Path('/tmp/claude-1000/s/242846329742/scratchpad/clock-overlay')
BOOT='11111111-2222-4333-8444-555555555555';GEN='a'*32;R1='r_'+'4'*32;A1='a_'+'3'*32;T1='t_'+'1'*32;T2='t_'+'2'*32

SEQ=[0]
def clock(now,fresh=True,timers=(),ringing=None,next_alarm=None,revision=1):
    SEQ[0]+=1
    return {'schema':1,'now_boot_ms':now,'health':{'fresh':fresh,'age_ms':300 if fresh else 9000,'seq':SEQ[0],'state_revision':revision},
      'state':{'schema':1,'boot_id':BOOT,'generation':GEN,'revision':revision,'observed_boot_ms':now-40,
        'time':{'state':'trusted','zone':'America/New_York','last_trusted_utc':'2026-12-26T21:00:00Z'},
        'settings':{'wakeword_stops':True,'button_tap':'snooze','button_hold':'stop'},'next_alarm':next_alarm,'timers':list(timers),'ringing':ringing}}
NEXT={'id':A1,'local':'7:00 AM','utc':'2026-12-27T12:00:00Z','zone':'America/New_York','offset':'-05:00'}
def timer(id,label,deadline,state='running',remaining=600000):
    return {'id':id,'label':label,'duration_ms':720000,'remaining_ms':remaining,'deadline_boot_ms':deadline if state=='running' else None,
            'state':state,'audible':True,'wake_screen':True,'revision':1}

class Live:
    """k.extra for the kiosk feed: each poll gets a fresh heartbeat (new seq), as control would serve it.
    mic=True adds the voice feed's 'mic-listening' indicator (the wake word is really listening)."""
    def __init__(s,mic=False,voice='idle',**kw):s.kw=kw;s.mic=mic or voice!='idle';s.vstate=voice
    def keys(s):return ['clock']+(['indicator','voice'] if s.mic else [])
    def __getitem__(s,key):
        if key=='indicator':return {'kind':'mic-listening','seq':1}
        if key=='voice':
            return {'state':s.vstate,'request_id':None if s.vstate=='idle' else 'q_'+'9'*32,'seq':0 if s.vstate=='idle' else 2,'text':None,'level':None}
        return clock(**s.kw)
def kiosk(browser,port,entries=()):
    k=M.Kiosk(browser,port,1,entries);k.acks=[]
    def ack(r):k.acks.append({**json.loads(r.request.post_data),'at':k.elapsed});r.fulfill(json={'ok':True})
    k.page.route('**/api/display/clock-ack',ack);return k
def box(k,q):
    b=k.page.locator(q).bounding_box();return b and [round(b['x']),round(b['y']),round(b['width']),round(b['height'])]
def on_top(k,q):
    return k.page.evaluate("""q=>{const L=document.getElementById('clockLayer'),e=document.querySelector(q),b=e.getBoundingClientRect();
      const all=[L,...L.querySelectorAll('*')];all.forEach(n=>n.style.pointerEvents='auto');
      const hit=document.elementsFromPoint(b.x+b.width/2,b.y+b.height/2);all.forEach(n=>n.style.pointerEvents='');
      return hit.length>0&&(e.contains(hit[0])||hit[0]===e)}""",q)
def shot(k,name):k.page.screenshot(path=str(OUT/f'{name}.png'),animations='disabled');print('  ',OUT/f'{name}.png',flush=True)

def timers_and_glyph(browser,port):
    k=kiosk(browser,port);k.extra=Live(now=100000,timers=[timer(T1,'Pasta',700000),timer(T2,'Eggs',None,'paused',95000)],next_alarm=NEXT)
    k.settle();shot(k,'01-glyph-and-timers')
    g=box(k,'.clock-glyph');assert g and g[1]>=1860 and g[1]+g[3]<=1920 and g[0]==60,('glyph in the bottom margin, left',g)
    assert k.page.locator('.clock-glyph').inner_text()=='⏰7:00 AM'.replace('⏰','⏰ '),k.page.locator('.clock-glyph').inner_text()
    p=box(k,'.clock-timers');assert p and p[1]>=440 and p[1]+p[3]<=1420,('timers inside the middle field, above the forecast',p)
    times=k.page.locator('.clock-timer-time').all_inner_texts();assert times[1]=='1:35 paused',times
    # more than three timers: three rows, the rest summarised
    many=[timer('t_'+str(i)*32,f'T{i}',100000+60000*i) for i in range(3,8)]
    k.extra=Live(now=100000,timers=[timer(T1,'Pasta',700000),timer(T2,'Eggs',None,'paused',95000)]+many,next_alarm=NEXT);k.run(1500)
    assert k.page.locator('.clock-timer').count()==3 and k.page.locator('.clock-timers-more').inner_text()=='+4 more'
    assert k.page.locator('.clock-timer-label').all_inner_texts()==['T3','T4','T5'],k.page.locator('.clock-timer-label').all_inner_texts()
    shot(k,'01b-many-timers')
    k.extra=Live(now=100000+k.elapsed,timers=[timer(T1,'Pasta',700000),timer(T2,'Eggs',None,'paused',95000)],next_alarm=NEXT);k.run(1500)
    times=k.page.locator('.clock-timer-time').all_inner_texts()
    first=times[0];k.run(3000);later=k.page.locator('.clock-timer-time').all_inner_texts()[0]
    assert later<first,('running timer counts down',first,later)
    assert k.page.locator('.clock-ring').is_hidden() and not k.acks,'nothing rings, nothing ACKed'
    assert not k.errors,k.errors

def ringing(browser,port):
    card={'publisher':'hermes','revision':1,'remaining_ms':90000,'message':{'schema':1,'id':'news','type':'text','title':'Headlines','placement':'card','content':{'body':'Something agents said.'}}}
    k=kiosk(browser,port,[card])
    ring={'ring_id':R1,'occurrences':[{'kind':'alarm','id':A1,'label':'Gym'}],'started_boot_ms':99000,'stop_boot_ms':699000}
    k.extra=Live(now=100000,ringing=ring,next_alarm=NEXT,revision=7)
    k.settle();shot(k,'02-ringing-over-card')
    r=box(k,'.clock-ring');assert r[1]<=440 and r[1]+r[3]>=1440 and r[0]==0 and r[2]==1080,('alert covers the middle field',r)
    assert on_top(k,'.clock-ring-title'),'alert paints above the agent card'
    assert k.page.locator('.clock-ring-title').inner_text()=='Gym'
    help=k.page.locator('.clock-ring-help').inner_text()
    assert 'button' in help and 'Hey Lumen' not in help,('owner policy alone never promises Hey Lumen',help)
    shown=[a for a in k.acks if a['shown']];assert shown,k.acks
    a=shown[-1];assert {x:a[x] for x in ('schema','boot_id','generation','ring_id','revision')}=={'schema':1,'boot_id':BOOT,'generation':GEN,'ring_id':R1,'revision':7},a
    n=len(k.acks);k.run(3000);assert len(k.acks)>=n+2,('heartbeat about 1 s',k.acks[n:])
    k.extra=Live(now=101000,ringing=ring,next_alarm=NEXT,revision=7,mic=True);k.run(2000)
    help=k.page.locator('.clock-ring-help').inner_text();assert 'Hey Lumen' in help,('mic listening: offered',help)
    shot(k,'02b-ringing-mic-listening')
    # the voice popup opens over the alert: it is no longer confirmed visible
    k.extra=Live(now=101500,ringing=ring,next_alarm=NEXT,revision=7,voice='thinking');k.run(2500)
    shot(k,'02c-ringing-covered-by-voice')
    covered=k.page.evaluate("()=>{const m=document.querySelector('#voiceLayer .voice-modal');return !!m&&!m.hidden}")
    assert covered,'the voice modal opened over the alert'
    assert k.acks[-1]['shown'] is False,('covered alert never confirmed',k.acks[-3:])
    k.extra=Live(now=102000,ringing=ring,next_alarm=NEXT,revision=7);k.run(3500)
    assert k.acks[-1]['shown'] is True,('uncovered again: confirmed again',k.acks[-3:])
    # the clock stops answering while ringing
    k.extra=Live(now=103000,fresh=False,ringing=ring,revision=7);k.run(2500);shot(k,'03-ringing-service-stale')
    assert k.page.locator('.clock-ring-title').inner_text()=='Alarm service not responding'
    assert k.acks[-1]['shown'] is False,k.acks[-3:]
    # stopped: alert gone, ACKs stop
    k.extra=Live(now=104000,next_alarm=NEXT,revision=8);k.run(2000);n=len(k.acks);k.run(3000)
    assert k.page.locator('.clock-ring').is_hidden() and len(k.acks)==n,'ACKs stop when nothing rings'
    assert not k.errors,k.errors

def held_timers(browser,port):
    k=kiosk(browser,port)
    held=lambda id,state:{**timer(id,'Bread',None,'paused',0),'state':state,'remaining_ms':None}
    k.extra=Live(now=100000,timers=[held(T1,'waiting_for_time'),held(T2,'interrupted')]);k.settle()
    assert k.page.locator('.clock-timer-time').all_inner_texts()==['waiting for the time','interrupted'],k.page.locator('.clock-timer-time').all_inner_texts()
    shot(k,'04-held-timers');assert not k.errors,k.errors

def long_labels(browser,port):
    """Any valid label (40 UTF-8 bytes, wide glyphs, groups) at every supported text scale stays inside the protected
    alert area, help included (code-lulu REREVIEW-a33ce4e-026f986)."""
    labels=['W'*40,'漢'*13,'😀'*10,'Wake up for the airport shuttle now ok']
    for scale in (0.85,1,1.25,1.5):
        k=M.Kiosk(browser,port,scale);k.acks=[]
        k.page.route('**/api/display/clock-ack',lambda r:r.fulfill(json={'ok':True}))
        for lab in labels+[None]:
            occ=[{'kind':'alarm','id':A1,'label':lab}] if lab else [{'kind':'alarm','id':A1},{'kind':'timer','id':T1}]
            ring={'ring_id':R1,'occurrences':occ,'started_boot_ms':99000,'stop_boot_ms':699000}
            k.extra=Live(now=100000,ringing=ring,revision=7);k.run(1500) if k.elapsed else k.settle()
            r=box(k,'.clock-ring')
            for part in ('.clock-ring-kicker','.clock-ring-title','.clock-ring-help'):
                b=box(k,part);assert b and b[1]>=r[1] and b[1]+b[3]<=r[1]+r[3] and b[0]>=0 and b[0]+b[2]<=1080,(scale,lab,part,b,r)
            fs=k.page.evaluate("()=>parseFloat(getComputedStyle(document.querySelector('.clock-ring-title')).fontSize)")
            assert fs>=28,(scale,lab,fs)
        shot(k,f'05-long-label-{scale}');k.page.close()

def old_control(browser,port):
    k=kiosk(browser,port);k.settle()
    assert k.page.locator('.clock-glyph').is_hidden() and k.page.locator('.clock-timers').is_hidden() and k.page.locator('.clock-ring').is_hidden()
    assert not k.acks and not k.errors,(k.acks,k.errors)

def main():
    OUT.mkdir(parents=True,exist_ok=True);server=M.serve();port=server.server_address[1]
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        for t in (timers_and_glyph,ringing,held_timers,long_labels,old_control):
            print(t.__name__,flush=True);t(b,port)
        b.close()
    server.shutdown();print('PASS')
if __name__=='__main__':main()
