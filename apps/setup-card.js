/* New-owner setup guidance: "Set up this mirror" in the middle field.
 *
 * Source: the kiosk feed's `setup` object (/api/display, lumenos-control setup_card.py), never a cached,
 * typed or agent-supplied address. Shown only while every check holds:
 *   - schema 1, status "ready", show_setup true (the daemon clears it at the owner's first sign-in; the
 *     owner's Display page can turn it back on);
 *   - base_url is an exact https://<IP literal>:<port> origin;
 *   - the feed answered within SETUP_STALE_MS on this page's own monotonic clock (a failed or slow poll
 *     drops the address rather than showing a stale one);
 *   - nothing with priority is on the glass: agent cards, legacy pages, the voice panel, sleep.
 * The card is plain DOM; nothing from the feed is interpreted as HTML. */
import {el, QRLink} from './components.js';

export const SETUP_STALE_MS = 10000;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Pure: the feed object -> {origin, host, tail} to show, or null. */
export function setupView(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.schema !== 1 || value.status !== 'ready' || value.show_setup !== true) return null;
  if (typeof value.base_url !== 'string' || value.base_url.length > 64) return null;
  let url;
  try { url = new URL(value.base_url); } catch { return null; }
  const host = url.hostname, ipv6 = host.startsWith('[') && host.endsWith(']');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/'
      || !url.port || !(IPV4.test(host) || ipv6) || url.origin !== value.base_url.replace(/\/$/, '')) return null;
  const fp = typeof value.certificate_sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.certificate_sha256)
    ? value.certificate_sha256.slice(-8).toUpperCase().match(/../g).join(':') : null;
  return {origin: url.origin, host: url.host, tail: fp};
}

/** host: the element the card renders into. blocked(): true while something with priority is showing. */
export function createSetupCard({host, blocked = () => false, monotonic = () => performance.now()}) {
  let view = null, seenAt = -Infinity, shownKey = '';
  function render() {
    const show = view && monotonic() - seenAt <= SETUP_STALE_MS && !blocked();
    const key = show ? JSON.stringify(view) : '';
    if (key === shownKey) return;
    shownKey = key;
    if (!show) { host.hidden = true; host.replaceChildren(); return; }
    let qr = null;
    try { qr = QRLink(view.origin + '/'); } catch { qr = null; }
    host.replaceChildren(el('div', {class: 'setup-canvas'}, [
      el('section', {class: 'setup-card', 'aria-label': 'Set up this mirror'}, [
        el('div', {class: 'setup-copy'}, [
          el('h2', {class: 'setup-title'}, 'Set up this mirror'),
          el('p', {class: 'setup-lead'}, 'On any device on this Wi‑Fi, open'),
          el('p', {class: 'setup-url'}, view.origin),
        ]),
        // The QR sits beside the certificate note, not under everything: at the largest
        // text size a stacked card ran past the middle field and clipped the code.
        el('div', {class: 'setup-foot'}, [
          qr,
          el('p', {class: 'setup-meta'}, view.tail
            ? `Your browser will warn that the connection isn’t private. Continue if the certificate ends in ${view.tail}.`
            : 'Your browser will warn that the connection isn’t private. That is expected for this mirror.'),
        ]),
      ]),
    ]));
    host.hidden = false;
  }
  return {
    /** Every good kiosk poll: the feed's setup object (or undefined on an older control). */
    apply(value) { view = setupView(value); seenAt = monotonic(); render(); },
    /** A failed poll: drop the address now. */
    unavailable() { view = null; render(); },
    /** Called on the renderer's 1 s tick: staleness and priority. */
    tick() { render(); },
    visible() { return shownKey !== ''; },
  };
}
