#!/usr/bin/env python3
"""Full-screen app stage in a real browser (apps/stage.js): a fake kiosk server hands out a tiny real H.264 clip
and a poster on the two fixed URLs, the mocked feed names the playing card as the stage, and the mocked media
status says when the sound is playing.

  clip      the layer covers the viewport with the strip in view; the card receipt is sent only after the first
            frame is on glass; the video plays only once the status reports an app run; the layer is gone after.
  poster    the clip is 404: the poster takes over, same receipt rule, animates while playing.
  neither   both 404: the layer never shows, no card receipt is ever sent, the text card stays in view.
  older OS  no `stage` in the feed: the card is confirmed as before and the stage URLs are never asked for.

The clip and poster are made with ffmpeg at test time; without ffmpeg the test is skipped. Local only: no
Mirror, no audio."""
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('stage_fixture', HERE / 'face-parity-browser.py')
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)
GEN = 'c' * 32
RUN = 'app-' + '5' * 32
IDLE = {'indicator': {'kind': None, 'seq': 1}, 'voice': {'state': 'idle', 'request_id': None, 'seq': 0, 'text': None, 'level': None},
        'ack': {'card': True, 'stage': True}}
STAGE = {'publisher': 'app_boo', 'id': 'playing', 'revision': 1, 'seconds': 2}
MEDIA = {'/api/stage/clip': ('clip', 'video/mp4'), '/api/stage/poster': ('poster', 'image/png')}
# In the page: for every ACK that carries the card, record what the stage layer had on glass at that moment.
HOOK = '''() => {
  window.__receipts = [];
  const real = window.fetch.bind(window);
  window.fetch = (url, init) => {
    if (String(url).endsWith('/api/display/ack')) {
      const body = JSON.parse(init.body);
      if (body.card) {
        const layer = document.getElementById('stageLayer'), video = layer.querySelector('video'), image = layer.querySelector('img');
        window.__receipts.push({hidden: layer.hidden, mode: layer.getAttribute('data-mode'),
          frame: video ? video.readyState >= 2 && video.videoWidth > 0 : false, poster: image ? image.complete && image.naturalWidth > 0 : false});
      }
    }
    return real(url, init);
  };
}'''
LOOK = '''() => {
  const box = e => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); };
  const layer = document.getElementById('stageLayer'), video = layer.querySelector('video'), image = layer.querySelector('img'), strip = layer.querySelector('.stage-strip');
  const z = id => Number(getComputedStyle(document.getElementById(id)).zIndex);
  return {hidden: layer.hidden, display: getComputedStyle(layer).display, mode: layer.getAttribute('data-mode'), running: layer.hasAttribute('data-run'),
    children: layer.children.length, layer: box(layer), video: box(video), image: box(image), strip: box(strip), text: strip ? strip.textContent : null,
    fit: video ? getComputedStyle(video).objectFit : image ? getComputedStyle(image).objectFit : null,
    ready: video ? video.readyState : null, paused: video ? video.paused : null, muted: video ? video.muted : null, time: video ? video.currentTime : null,
    src: video ? video.getAttribute('src') : image ? image.getAttribute('src') : null,
    animation: image ? getComputedStyle(image).animationName : null,
    z: [z('stageLayer'), z('agentDisplay'), z('clockLayer'), z('voiceLayer')], view: [innerWidth, innerHeight],
    cards: document.querySelectorAll('.display-window').length, videos: document.querySelectorAll('#stageLayer video, #stageLayer img').length};
}'''


class Files(M.Quiet):
    """The repo as the kiosk site, plus the two stage URLs: bytes while the test says a run is live, else 404."""
    def do_GET(self):
        path, _, query = self.path.partition('?')
        if path not in MEDIA:
            return super().do_GET()
        key, mime = MEDIA[path]
        self.server.hits.append(self.path)
        body = self.server.media.get(key)
        if body is not None:
            self.server.release.wait(10)   # the test holds the bytes back to look at the page before they arrive
        if query or body is None:
            self.send_error(400 if query else 404)
            return
        start, end = 0, len(body) - 1
        match = re.fullmatch(r'bytes=(\d+)-(\d*)', self.headers.get('Range', ''))
        if match:
            start, end = int(match.group(1)), min(end, int(match.group(2) or end))
        self.send_response(206 if match else 200)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Accept-Ranges', 'bytes')
        if match:
            self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, len(body)))
        self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        try:
            self.wfile.write(body[start:end + 1])
        except (BrokenPipeError, ConnectionResetError):
            pass


def make_media(ffmpeg, folder):
    """A 2 s 1080x1920 60 fps H.264 High clip (the admitted stage profile) and a poster, a few kB each."""
    clip, poster = folder / 'clip.mp4', folder / 'poster.png'
    quiet = [ffmpeg, '-hide_banner', '-loglevel', 'error', '-y']
    subprocess.run(quiet + ['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=60:duration=2', '-an', '-c:v', 'libx264', '-profile:v', 'high',
                            '-level', '4.2', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '40', '-movflags', '+faststart', str(clip)],
                   check=True, timeout=120)
    subprocess.run(quiet + ['-f', 'lavfi', '-i', 'color=c=0x203040:size=540x960', '-frames:v', '1', str(poster)], check=True, timeout=60)
    return clip.read_bytes(), poster.read_bytes()


class Scene:
    """One kiosk page showing Boo's playing card, with the ACKs and the media status mocked."""
    def __init__(self, browser, server, stage=STAGE):
        self.server, self.playing, self.acks = server, False, []
        entry = M.row('playing', 'stage', 'text', 'Face in the glass\n\nStop it from the Apps page on your phone.')
        entry['publisher'] = 'app_boo'
        entry['message'].update(title='Boo is playing', source='Boo app')
        self.entry = entry
        self.k = k = M.Kiosk(browser, server.server_port, 1)
        k.frame['generation'] = GEN
        k.extra = dict(IDLE)
        self.stage = stage
        self.posts = []
        k.page.on('request', lambda r: self.posts.append(r.url) if r.method != 'GET' and '/api/display/ack' not in r.url else None)
        k.page.route('**/api/display/ack', lambda route: (self.acks.append({**json.loads(route.request.post_data), 'at': k.elapsed}), route.fulfill(json={'ok': True})))
        k.page.route('**/api/media/status', lambda route: route.fulfill(
            json={'state': 'playing', 'request_id': RUN} if self.playing else {'state': 'idle', 'request_id': None}))
        k.settle()
        k.page.evaluate(HOOK)
        assert self.look()['hidden'] and not server.hits, 'nothing staged before the feed says so'

    def look(self):
        return self.k.page.evaluate(LOOK)

    def card_acks(self):
        return [v for v in self.acks if 'card' in v]

    def present(self):
        """The feed shows the playing card and, with it, the stage."""
        self.k.frame['entries'] = [self.entry]
        self.k.frame['seq'] += 1
        if self.stage:
            self.k.extra = {**IDLE, 'stage': self.stage}

    def withdraw(self):
        self.k.frame['entries'] = []
        self.k.frame['seq'] += 1
        self.k.extra = dict(IDLE)

    def until(self, test, what, real_ms=8000):
        """Wait in real time (the installed page clock keeps running) for the browser's own media work."""
        for _ in range(real_ms // 25):
            if self.k.page.evaluate(test):
                return
            self.k.page.wait_for_timeout(25)
        raise AssertionError('timed out waiting for ' + what + ': ' + json.dumps(self.look()))

    def close(self):
        assert not self.k.errors, self.k.errors
        assert not self.posts, self.posts
        self.k.page.close()


def covers(view):
    assert view['hidden'] is False and view['display'] != 'none', view
    assert view['layer'] == [0, 0, *view['view']] and view['view'] == [1080, 1920], view
    assert view['fit'] == 'cover', view
    assert view['text'] == 'Boo · Stop from the Apps page', view
    x, y, w, h = view['strip']
    assert w > 200 and h > 20 and x >= 0 and x + w <= 1080 and y >= 0, view
    assert y + h <= 1860, 'the strip stays out of the mic glyph margin (y 1860-1920): %r' % (view['strip'],)
    stage, cards, clock, voice = view['z']
    assert cards < stage < clock < voice, view['z']
    assert view['cards'] == 1, 'the text card is still rendered underneath'


def clip_run(browser, server, media):
    server.media, server.hits = dict(media), []
    s = Scene(browser, server)
    server.release.clear()
    s.present()
    s.until("!!document.querySelector('#stageLayer video')", 'the video element')
    # The clip has not arrived: the text card is on glass, the layer is not, and no receipt may go out.
    s.k.page.wait_for_timeout(700)
    view = s.look()
    assert view['src'] == '/api/stage/clip' and view['muted'] and view['paused'] and view['ready'] < 2, view
    assert view['hidden'] and view['cards'] == 1, view
    assert not s.card_acks(), 'no receipt before the first frame is painted: %r' % s.card_acks()
    assert len(s.acks) > 0
    server.release.set()
    s.until("document.querySelector('#stageLayer video').readyState >= 2", 'the first frame')
    s.until("window.__receipts.length > 0", 'the receipt')
    view = s.look()
    covers(view)
    assert view['mode'] == 'video' and view['video'] == view['layer'] and view['paused'] and view['time'] == 0, view
    s.k.page.wait_for_timeout(300)   # let the routed ACK reach this side
    receipts = s.k.page.evaluate('window.__receipts')
    assert s.card_acks() and receipts, 'receipt after the first frame'
    assert s.card_acks()[0]['card'] == {'publisher': 'app_boo', 'id': 'playing', 'revision': 1, 'generation': GEN, 'state': 'shown', 'stage': True}
    assert all(v['card'].get('stage') is True for v in s.card_acks()), 'every stage receipt carries the marker'
    assert all(r == {'hidden': False, 'mode': 'video', 'frame': True, 'poster': False} for r in receipts), receipts
    s.k.run(1000)
    assert s.look()['paused'], 'the page never starts playback itself'
    s.playing = True
    s.k.run(500)
    s.until("(v => v && !v.paused && v.currentTime > 0.2)(document.querySelector('#stageLayer video'))", 'playback')
    covers(s.look())
    # The sound ends: the layer goes within one status poll and the receipt goes with it.
    s.playing = False
    s.k.run(250)
    view = s.look()
    assert view['hidden'] and view['display'] == 'none' and view['children'] == 0 and view['videos'] == 0, view
    mark = s.k.elapsed
    s.k.run(2500)
    assert not [v for v in s.card_acks() if v['at'] > mark + 250], 'no receipt once the layer is gone'
    assert view['cards'] == 1
    clip_hits = [h for h in server.hits if h == '/api/stage/clip']
    assert clip_hits and set(server.hits) == {'/api/stage/clip'}, server.hits
    # The card leaves; a new run (next revision) gets a fresh element and starts from the first frame again.
    s.withdraw()
    s.k.run(1500)
    s.entry['revision'] = 2
    s.stage = {**STAGE, 'revision': 2}
    s.present()
    s.until("!!document.querySelector('#stageLayer video')", 'the second video element')
    s.until("document.querySelector('#stageLayer video').readyState >= 2", 'the second first frame')
    s.until("window.__receipts.length > %d" % len(receipts), 'the second receipt')
    view = s.look()
    covers(view)
    assert view['paused'] and view['time'] == 0, view
    s.k.page.wait_for_timeout(300)   # let the routed ACK reach this side
    assert s.card_acks()[-1]['card']['revision'] == 2, s.card_acks()[-1]
    # Its own timer (seconds + 1.5 s) clears a run the OS never ends.
    s.playing = True
    s.k.run(4000)
    assert s.look()['hidden'] and s.look()['children'] == 0, s.look()
    s.close()
    return len(clip_hits)


def poster_run(browser, server, media):
    server.media, server.hits = {'clip': None, 'poster': media['poster']}, []
    s = Scene(browser, server)
    server.release.clear()
    s.present()
    s.until("!!document.querySelector('#stageLayer img')", 'the poster element')
    s.k.page.wait_for_timeout(700)
    view = s.look()
    assert view['hidden'] and view['cards'] == 1 and view['videos'] == 1, view
    assert not s.card_acks(), 'no receipt before the poster is painted: %r' % s.card_acks()
    server.release.set()
    s.until("(i => i.complete && i.naturalWidth > 0)(document.querySelector('#stageLayer img'))", 'the poster')
    s.until("window.__receipts.length > 0", 'the receipt')
    view = s.look()
    covers(view)
    assert view['mode'] == 'poster' and view['image'] == view['layer'] and view['src'] == '/api/stage/poster', view
    assert not view['running'] and view['animation'] == 'none', view
    s.k.page.wait_for_timeout(300)   # let the routed ACK reach this side
    receipts = s.k.page.evaluate('window.__receipts')
    assert all(v['card'].get('stage') is True for v in s.card_acks())
    assert s.card_acks() and all(r == {'hidden': False, 'mode': 'poster', 'frame': False, 'poster': True} for r in receipts), receipts
    s.playing = True
    s.k.run(500)
    view = s.look()
    assert view['running'] and view['animation'] == 'stage-poster-run', view
    # Stop from the owner page: the feed drops the stage and the card together.
    s.withdraw()
    s.k.run(1250)
    view = s.look()
    assert view['hidden'] and view['children'] == 0 and view['cards'] == 0, view
    assert '/api/stage/clip' in server.hits and '/api/stage/poster' in server.hits, server.hits
    s.close()


def neither_run(browser, server):
    server.media, server.hits = {'clip': None, 'poster': None}, []
    s = Scene(browser, server)
    s.present()
    for _ in range(24):
        s.k.run(250)
        view = s.look()
        assert view['hidden'] and view['display'] == 'none', view
    assert view['children'] == 0 and view['cards'] == 1, view
    assert not s.card_acks(), 'no picture, so no receipt and no sound: %r' % s.card_acks()
    assert len(s.acks) >= 3, 'the mic ACK keeps going without the card'
    assert server.hits == ['/api/stage/clip', '/api/stage/poster'], server.hits
    s.close()


def picture_only(browser, server, media, mode):
    """A waived card must not flash while loading, on fallback, or after local teardown."""
    server.media, server.hits = dict(media), []
    if mode == 'poster':
        server.media['clip'] = None
    s = Scene(browser, server, stage={**STAGE, 'without_card': True})
    server.release.clear()
    s.present()
    s.until("!!document.querySelector('#stageLayer video, #stageLayer img')", 'loading')
    s.k.page.wait_for_timeout(400)
    view = s.look()
    assert view['hidden'] and not view['cards'] and view['strip'] is None and not s.card_acks(), view
    server.release.set()
    s.until("window.__receipts.length > 0", 'picture-only receipt')
    s.k.page.wait_for_timeout(300)
    view = s.look()
    assert not view['hidden'] and view['mode'] == mode and view['strip'] is None and not view['cards'], view
    assert s.card_acks() and all(v['card'] == {'publisher': 'app_boo', 'id': 'playing', 'revision': 1,
                                               'generation': GEN, 'state': 'shown', 'stage': True} for v in s.card_acks())
    s.playing = True
    s.k.run(500)
    s.playing = False
    s.k.run(500)
    view = s.look()
    assert view['hidden'] and not view['cards'] and not view['children'], view
    # The same app on the next ordinary revision gets its full card and strip back.
    s.withdraw()
    s.k.run(1500)
    s.entry['revision'] = 2
    s.stage = {**STAGE, 'revision': 2}
    s.present()
    s.until("!document.getElementById('stageLayer').hidden", 'labelled replacement')
    covers(s.look())
    s.close()


def older_os_run(browser, server, media):
    server.media, server.hits = dict(media), []
    s = Scene(browser, server, stage=None)
    s.present()
    s.k.run(4000)
    view = s.look()
    assert view['hidden'] and view['children'] == 0 and view['cards'] == 1, view
    assert len(s.card_acks()) >= 2, 'the plain card receipt is unchanged'
    assert all('stage' not in v['card'] for v in s.card_acks()), 'an ordinary card never carries the stage marker'
    assert not server.hits, server.hits
    s.close()


def main():
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        print('stage browser test skipped: ffmpeg is not installed')
        return 0
    with tempfile.TemporaryDirectory() as folder:
        clip, poster = make_media(ffmpeg, Path(folder))
    media = {'clip': clip, 'poster': poster}
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Files, directory=str(M.ROOT)))
    server.media, server.hits, server.release = {}, [], Event()
    server.release.set()
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
            probe = browser.new_page()
            h264 = probe.evaluate('''document.createElement('video').canPlayType('video/mp4; codecs="avc1.64002A"')''')
            probe.close()
            if h264:
                print(json.dumps({'clip_bytes': len(clip), 'clip_requests': clip_run(browser, server, media)}))
                picture_only(browser, server, media, 'video')
            else:
                print('clip scenario skipped: this Chromium has no H.264 decoder')
            picture_only(browser, server, media, 'poster')
            poster_run(browser, server, media)
            neither_run(browser, server)
            older_os_run(browser, server, media)
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('stage browser test passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
