#!/usr/bin/env python3
"""A visible installed-app card with voice idle: the renderer ACK must carry the card receipt
often enough for control's 2 s freshness budget, with the frame generation, and drop it at once
when the card goes away. Local mocked kiosk only (face-parity fixture); no Mirror, no audio."""
import importlib.util
import json
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('card_ack_fixture', HERE / 'face-parity-browser.py')
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)
spec_clock = importlib.util.spec_from_file_location('card_ack_clock_fixture', HERE / 'clock-overlay-browser.py')
C = importlib.util.module_from_spec(spec_clock)
spec_clock.loader.exec_module(C)
GEN = 'a' * 32
IDLE = {'indicator': {'kind': None, 'seq': 1}, 'voice': {'state': 'idle', 'request_id': None, 'seq': 0, 'text': None, 'level': None}}
# In the page: flag any ACK that carries the card while a protected surface (ring, voice modal, including its
# exit transition) is still in the DOM unhidden.
HOOK = '''() => {
  window.__cardLeaks = [];
  const real = window.fetch.bind(window);
  window.fetch = (url, init) => {
    if (String(url).endsWith('/api/display/ack')) {
      const body = JSON.parse(init.body);
      const cover = document.querySelector('#clockLayer .clock-ring:not([hidden]), #voiceLayer .voice-modal:not([hidden])');
      if (body.card && cover) window.__cardLeaks.push(cover.className);
    }
    return real(url, init);
  };
}'''


ACK_CARD = {'ack': {'card': True}}  # a control that accepts the card receipt advertises it in the feed
LEGACY = ('indicator', 'indicator_seq', 'voice', 'voice_seq')


class Fed:
    """k.extra: another feed's fields plus the ack advertisement (Live is dict-like, so wrap it)."""
    def __init__(s, base, extra=ACK_CARD): s.base = base; s.extra = extra
    def keys(s): return list(s.base.keys()) + list(s.extra)
    def __getitem__(s, key): return s.extra[key] if key in s.extra else s.base[key]


def legacy(browser, port):
    """An older control (0.6.3): no ack advertisement, /ack takes exactly the four legacy keys or 400.
    An ordinary agent card with a 32-hex generation and a listening mic glyph: every ACK stays legacy-shaped
    and is accepted, and the mic glyph is confirmed."""
    k = M.Kiosk(browser, port, 1, entries=[M.row('weather', 'card', 'text', 'Rain at four')])
    k.frame['generation'] = 'b' * 32
    k.extra = {'indicator': {'kind': 'mic-listening', 'seq': 1}, 'voice': IDLE['voice']}
    acks, refused = [], []

    def ack(route):
        body = json.loads(route.request.post_data)
        if tuple(sorted(body)) != LEGACY:
            refused.append(body); route.fulfill(status=400, json={'error': 'ack_invalid'}); return
        acks.append(body); route.fulfill(json={'ok': True})
    k.page.route('**/api/display/ack', ack)
    k.settle()
    k.run(6000)
    assert not refused, refused[:3]
    assert len(acks) >= 2 and acks[-1]['indicator'] == 'shown', acks[-3:]
    assert k.page.locator('.display-window').count() == 1
    assert not k.errors, k.errors
    k.page.close()
    return len(acks)


def card_acks(acks, since):
    return [v for v in acks if v['at'] >= since and v.get('card', {}).get('publisher') == 'app_boo']


def assert_steady(acks, since, until):
    card = [v for v in acks if since <= v['at'] <= until and v.get('card', {}).get('publisher') == 'app_boo']
    assert len(card) >= 3, acks[-12:]
    gaps = [b['at'] - a['at'] for a, b in zip(card, card[1:])]
    assert max(gaps) <= 1500, gaps  # well inside control's 2 s ACK freshness
    return gaps


def main():
    server = M.serve()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
            k = M.Kiosk(browser, server.server_port, 1, entries=[M.row('playing', 'card', 'text', 'Boo is playing')])
            k.frame['generation'] = GEN
            k.frame['entries'][0]['publisher'] = 'app_boo'
            k.extra = Fed(IDLE)
            acks = []

            def ack(route):
                acks.append({**json.loads(route.request.post_data), 'at': k.elapsed})
                route.fulfill(json={'ok': True})
            k.page.route('**/api/display/ack', ack)
            k.settle()
            k.page.evaluate(HOOK)
            k.run(10000)
            card = [v for v in acks if v.get('card', {}).get('publisher') == 'app_boo']
            assert len(card) >= 8, acks
            assert all(v['card'] == {'publisher': 'app_boo', 'id': 'playing', 'revision': card[0]['card']['revision'],
                                     'generation': GEN, 'state': 'shown'} for v in card), card
            gaps = [b['at'] - a['at'] for a, b in zip(card, card[1:])]
            assert max(gaps) <= 1500, gaps  # well inside control's 2 s ACK freshness

            # A ringing clock alert covers the card: the receipt goes at once, the mic glyph stays truthful,
            # and the card comes back only after the ring retires and the card repaints.
            ring = {'ring_id': C.R1, 'occurrences': [{'kind': 'alarm', 'id': C.A1, 'label': 'Test alarm'}],
                    'started_boot_ms': 99000, 'stop_boot_ms': 699000}
            k.extra = Fed(C.Live(now=100000, ringing=ring, next_alarm=C.NEXT, revision=7, mic=True))
            k.run(2500)
            assert k.page.locator('.clock-ring').is_visible()
            mark = k.elapsed
            k.run(3000)
            assert not card_acks(acks, mark), card_acks(acks, mark)
            mic = [v for v in acks if v['at'] >= mark]
            assert mic and all(v['indicator'] == 'shown' for v in mic), mic[-3:]
            k.extra = Fed(C.Live(now=103000, ringing=None, next_alarm=C.NEXT, revision=8, mic=True))
            k.run(2500)
            assert not k.page.locator('.clock-ring').is_visible()
            back = k.elapsed
            k.run(4000)
            assert_steady(acks, back, k.elapsed)

            # The voice modal over the card: same rule, including its exit transition.
            k.extra = Fed({'indicator': {'kind': 'mic-recording', 'seq': 2},
                           'voice': {'state': 'listening', 'request_id': 'q_' + '9' * 32, 'seq': 3, 'text': None, 'level': 0.4}})
            k.run(1500)
            assert k.page.locator('.voice-modal').is_visible()
            mark = k.elapsed
            k.run(3000)
            assert not card_acks(acks, mark), card_acks(acks, mark)
            k.extra = Fed({'indicator': {'kind': None, 'seq': 3},
                           'voice': {'state': 'idle', 'request_id': None, 'seq': 4, 'text': None, 'level': None}})
            k.run(2500)
            assert not k.page.locator('.voice-modal').is_visible()
            back = k.elapsed
            k.run(4000)
            assert_steady(acks, back, k.elapsed)
            leaks = k.page.evaluate('window.__cardLeaks')
            assert not leaks, leaks

            # The card leaves the frame: the next ACK no longer carries it.
            k.frame['entries'] = []
            k.frame['seq'] += 1
            before = len(acks)
            k.run(3000)
            later = acks[before:]
            assert later and not any('card' in v for v in later[1:]), later
            assert not k.errors, k.errors
            # The control stops advertising (a rollback to an older root): legacy shape again at once.
            k.frame['entries'] = [M.row('playing', 'card', 'text', 'Boo is playing')]
            k.frame['entries'][0]['publisher'] = 'app_boo'
            k.frame['entries'][0]['revision'] = 2  # the retired revision 1 is never resurrected
            k.frame['seq'] += 1
            k.run(2500)
            assert card_acks(acks, k.elapsed - 1500), 'card back with the advertisement'
            k.extra = IDLE
            k.run(1500)
            mark = k.elapsed
            k.run(3000)
            assert all(tuple(sorted(set(v) - {'at'})) == LEGACY for v in acks if v['at'] >= mark), acks[-3:]
            print(json.dumps({'card_ack_gaps_ms': gaps, 'after_removal': len(later)}))
            k.page.close()
            print(json.dumps({'legacy_acks_accepted': legacy(browser, server.server_port)}))
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('card ACK browser test passed')


if __name__ == '__main__':
    sys.exit(main())
