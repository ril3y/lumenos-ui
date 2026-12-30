#!/usr/bin/env python3
"""Local mocked kiosk: epoch-only repaint, heartbeat and capability withdrawal. No device/audio."""
import importlib.util
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('paint_fixture', HERE / 'face-parity-browser.py')
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


def main():
    server = M.serve()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
            k = M.Kiosk(browser, server.server_port, 1, entries=[])
            k.frame['generation'] = 'a' * 32
            k.frame['paint_epoch'] = 'b' * 32
            k.extra = {'ack': {'card': True, 'epoch': True},
                       'indicator': {'kind': None, 'seq': 1},
                       'voice': {'state': 'idle', 'seq': 0, 'request_id': None, 'text': None, 'level': None}}
            acks = []

            def ack(route):
                acks.append({**json.loads(route.request.post_data), 'at': k.elapsed})
                route.fulfill(json={'ok': True})

            k.page.route('**/api/display/ack', ack)
            k.settle()
            k.run(4000)
            seen = [r for r in acks if r.get('epoch') == 'b' * 32]
            assert len(seen) >= 3, acks
            assert max(b['at'] - a['at'] for a, b in zip(seen, seen[1:])) <= 1500
            # Same generation, same frame seq and no content edit: epoch alone needs new proof.
            k.frame['paint_epoch'] = 'c' * 32
            k.run(3000)
            c = [r for r in acks if r.get('epoch') == 'c' * 32]
            assert c, acks[-6:]
            first = acks.index(c[0])
            assert all(r.get('epoch') != 'b' * 32 for r in acks[first:])
            k.extra['ack'] = {'card': True}
            k.run(2000)
            assert 'epoch' not in acks[-1], acks[-3:]
            assert sorted(set(acks[-1]) - {'at'}) == ['indicator', 'indicator_seq', 'voice', 'voice_seq']
            assert not k.errors, k.errors
            k.page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('paint epoch browser PASS: epoch-only repaint, idle heartbeat, capability withdrawal')


if __name__ == '__main__':
    main()
