import test from 'node:test';
import assert from 'node:assert/strict';
import {setupView, SETUP_STALE_MS} from '../apps/setup-card.js';

const FP = 'c1e9269d9109284d237ea004b2b57921f9abe26c6526d2962c37f312f404941e';
const ready = (o = {}) => ({schema: 1, base_url: 'https://192.168.1.196:8443', certificate_sha256: FP,
  owner_signed_in: false, show_setup: true, status: 'ready', ts: 1, ...o});

test('ready feed shows the exact origin and a readable fingerprint tail', () => {
  assert.deepEqual(setupView(ready()), {origin: 'https://192.168.1.196:8443', host: '192.168.1.196:8443', tail: 'F4:04:94:1E'});
  assert.equal(setupView(ready({base_url: 'https://[fd00::5]:8443'})).host, '[fd00::5]:8443');
  assert.equal(setupView(ready({certificate_sha256: null})).tail, null);
});

test('nothing shows unless schema 1, ready and show_setup', () => {
  for (const bad of [null, undefined, [], 'x', ready({schema: 2}), ready({status: 'address_changed'}), ready({status: 'unavailable', base_url: null}),
    ready({show_setup: false}), ready({show_setup: 'true'})]) assert.equal(setupView(bad), null, JSON.stringify(bad));
});

test('only an exact https IP-literal origin with a port is accepted', () => {
  for (const url of ['http://192.168.1.196:8443', 'https://mirror.local:8443', 'https://192.168.1.196', 'https://192.168.1.196:8443/x',
    'https://192.168.1.196:8443/?a', 'https://u:p@192.168.1.196:8443', 'https://192.168.1.256:8443', 'https://evil.example/192.168.1.196:8443',
    'javascript:alert(1)', 'https://192.168.1.196:8443#f', 'x'.repeat(80), 42])
    assert.equal(setupView(ready({base_url: url})), null, String(url));
});

test('stale window is ten seconds', () => assert.equal(SETUP_STALE_MS, 10000));
