# Display v1: schema and renderer checkpoint

Status: local implementation and browser evidence, not deployed on a Mirror. The companion image service now has a runnable local HTTPS/Unix implementation. Branch
`feat/typed-display-code-lulu`, based on UI `19b4933`. No Mirror changes.

The agent fetches information; the Mirror displays bounded data in its own
components. Any agent can use the same protocol. Hermes is an optional client.
The image-owned `lumenos-control` service owns authentication, scopes, publisher
identity, quotas, assets and native playback. The signed UI release owns rendering.
Agents never send HTML, JavaScript, CSS, paths or executable commands.

## One contract

`apps/display-schema.js` exports the executable `normalizeDisplay` validator and
`DISPLAY_SCHEMA`; `schemas/display-v1.json` is generated from it and checked in
Node tests. The native service must enforce the same schema plus the domain
checks: UTF-8 byte limits, control/surrogate rejection, HTTPS QR URL checks and
exact table row width. JSON Schema annotations alone do not enforce those checks.
Validate before persistence or publication; renderer validation is defense in depth.
The service should bound raw request bytes to 64 KiB before parsing JSON.

Common fields: `schema:1`, `id`, `type`, `content`; optional `title`, `source`,
`priority` (`normal`/`attention`), `ttl_s` (5–3600, default 120), `replace`
(default false), `dismissible` (default true), `placement` (toast/card/half/stage). IDs and asset IDs are 1–64 ASCII
letters, digits, `_` or `-`. Unknown fields refuse, including nested objects.
Publisher is derived from the authenticated key, never from this body.

| Type | Content | Bounds |
| --- | --- | --- |
| text | body, format plain/markdown | 8192 UTF-8 bytes, 128 lines |
| list | items: title, subtitle, source, time, optional thumb_asset_id/link | 20 items; title 160, subtitle 512 bytes |
| image | asset_id, caption, fit contain/cover | caption 240 bytes |
| gallery | images: asset_id/caption, fit | 1–8 images |
| table | columns, rows | 1–6 columns; 20 rows; 256 bytes/cell |
| media | asset_id, loop:false | registered local video only |
| audio | sound_id OR asset_id | native capability required |
| notify | text, level info/warning | 512 bytes |

Titles are 120 bytes and source labels 80 bytes. Agents cannot claim a trusted
publisher identity through a source label: the header separately shows the
service-assigned publisher. Images are admitted local asset IDs, not URLs. The
renderer requests only `/api/display/assets/<id>` when the trusted bridge says it
exists. That endpoint must authorize kiosk access and return admitted raster
content with exact MIME, size and decoded pixel limits, never SVG or redirects.
Remote image ingestion/streaming is deferred; SSRF defenses belong in that
separate native fetcher, never in a browser URL filter.

HTTPS list links generate QR codes locally. They are not anchors and are never
fetched by the renderer. QR destinations are untrusted external links; scanning
is an owner action. Markdown supports simple headings, bullets, emphasis and code;
links become captions, raw HTML remains literal, agent color/effect syntax is inert.

Example request to the future authenticated endpoint:

```json
{"schema":1,"id":"headlines","type":"list","title":"Top headlines","ttl_s":120,"replace":true,"content":{"items":[{"title":"Example headline","subtitle":"An agent-provided summary","source":"Example publisher","link":"https://example.org/story"}]}}
```

## HTTP and MCP mapping

The companion image service implements the display routes. Media endpoints remain unavailable. The original offline MCP `show_card` profile is a legacy prototype; use the typed profile for this service.

| HTTP | MCP tool | Scope / behavior |
| --- | --- | --- |
| POST /v1/show | show | cards:write; typed message above |
| POST /v1/notify | notify | cards:write; notify schema |
| DELETE /v1/show/{id}, POST /v1/clear | clear | cards:write; own id/all own messages |
| POST /v1/media/play | media_play | media:control; registered asset |
| POST /v1/media/pause | media_pause | media:control; unsupported until broker supports pause |
| POST /v1/media/stop | media_stop | media:control; owned job only |
| PUT /v1/volume | set_volume | audio:control; native capped range |
| GET /v1/state | get_state | state:read; capabilities/status, no camera/audio |

Keys/pairing and TLS are prerequisites to enabling LAN routes. No anonymous
phase-1 endpoint or default key. Request IDs are idempotency keys bound to
publisher, route and canonical payload; a different payload with the same key
must conflict. A display acknowledgment means accepted, not seen or played.
`media`/`audio` display content never grants media scopes or initiates playback.
The UI play button delegates to a native broker which independently checks owner,
asset, scope, quarantine and hardware state. No DOM audio/video/autoplay fallback.
At this checkpoint native audio, pause, volume and video bridges are unavailable;
the renderer says so. This does not claim speaker headroom or media qualification.

## Renderer bridge

Load `apps/display.css`; call `shell.attachDisplay({host, capabilities, emit,
onDismiss})` explicitly. The main kiosk polls the fixed same-origin /api/display bridge and posts revision-bound dismissals; no key/password reaches the face. The image must provide that bridge.
The bridge supplies `imageAssets`, `localVideo`, `localAudio` capabilities; all
are false by default. It also owns a timer calling `tick()` (for expiry), resize
updates, and keyboard/gesture navigation calling `next(+1/-1)`; Escape should
invoke the owner close action. Quiet/asleep states hide the surface without waking
or changing presence policy. Service TTL continues while hidden.

A snapshot frame passed to `apply` is:

```json
{"schema":1,"generation":"service-boot-id","seq":7,"entries":[{"publisher":"agent-name","revision":1,"remaining_ms":90000,"message":{"schema":1,"id":"status","type":"text","content":{"body":"Example response"}}}]}
```

The bridge is trusted local image code, not agent input. Generation changes only
on service restart; seq increases; per-message revision increases on replacement.
Repeated snapshots do not extend a deadline. Deletion, owner dismissal and expiry
cannot resurrect the same revision on an unrelated frame update. Older sequences
and remembered retired generations refuse. Frame application is atomic on error.
Replay history is bounded (512 message revisions, 32 generations); this is a
volatile view, not durable authorization. The service must retain the authoritative
expiry/dismissal state and never replay a retired generation.

Regions-v2 keeps one foreground and at most three toasts. Priority orders toasts only; it never grants a right to wake the display or bypass placement. Previous/Next controls page the selected content; they never reveal a retired foreground. Close is always available, even when an agent requests
`dismissible:false`; it dismisses the selected message. Service-side dismissal
must persist for its remaining lifetime. Labels/controls survive progress ticks.
The bridge must handle native media TTL, stop, and terminal status; hiding or
removing a DOM card is not proof playback stopped.

## Verification and limitations

Run `npm test`, `python3 -m unittest discover -s release -p test_release.py`, and
`python3 tests/display-layout.py` (Python Playwright plus Chromium required).
Browser checks cover eight types at 1080×1920, 1120×860 and 540×960 at DPR 2,
including stable controls, Close, pagination, no active media/navigation and no
sample overflow. Screenshots are under `evidence/display-v1/`. Samples explicitly
say Sample and are not live news. Maximum admitted text may vertically scroll;
normal lists/tables/text paginate without reducing font size. No device, audio,
voice, live key, network control service or actual media playback was tested.

Approved Stage follow-up: `size` is glance/read (default read for >5 list items or
>600 text code points). At the physical 1080×1920 canvas, the Stage starts at
x60/y200 and ends at x1020/y1860, with context clock/weather above. Tokens are
150/120/64/48/36/28, black backgrounds, no agent-defined scene styling. This
checkpoint implements Stage takeover, not the separately proposed idle-widget
redesign or a native video rectangle broker. See full-kiosk-stage.png.

The default host MCP profile now has `show(message,idempotency_key)`,
`notify(message,idempotency_key)`, `clear(id)` and `get_state()` against the running
service contract; it does not register native playback tools while that capability
is absent. The image-side endpoint set also supports POST /v1/clear for clearing
all messages owned by the key. Requests/voice remain a separate later profile.

Release compatibility: this UI now declares platform_api 2 for the fixed local
display/settings bridge. Existing API-1 images must refuse it. The image owner
should advertise API 2 only after the control component, Unix permissions and
proxy are packaged and validated together; changing the supported-number list
alone is insufficient. No release has been published by this work.

## Owner reading scale and column priority

`textScale` is an owner setting, never a field controlled by an agent card.
Choices: Compact 0.85, Default 1.0, Large 1.25, Extra large 1.5. The owner LAN page
persists it; the kiosk bridge applies it. Preview Settings also offers the same
choices. All six renderer tokens and the metadata floor are multiplied by that
factor. Type never shrinks to make a card fit. The Stage rectangle is unchanged
at every factor; Stage takeover intentionally covers the reflection as in the
brief. This is a renderer/token change, not a rewrite of legacy idle widgets:
those must adopt these shared tokens while keeping their reserved face columns.

Lists and tables reduce rows first; headers, summaries, captions and cells then
clamp with an ellipsis. Remaining items/columns/text continue on pages. Full
clamped strings remain in the DOM and title attributes for accessible reading.
Text and notices use a conservative scale-aware line budget; explicit line breaks
also count. Only owner controls, not hidden overflow, navigate the pages. The
image error's `hidden` state is now protected against author display rules.

Table columns may be `{label, priority}` with priority an integer 0–5, lower first;
ties preserve input order. Original row associations stay attached to the original
column indices. Lower-priority columns go on later pages as space tightens.
Legacy string columns normalize to `{label: string, priority: 2}`. Example:

```json
{"schema":1,"id":"comparison","type":"table","content":{"columns":[{"label":"Name","priority":0},{"label":"Details","priority":5}],"rows":[["Example","A longer explanation"]]}}
```

Run `python3 tests/display-scale-browser.py`. It checks maximum admitted lengths
for eight types at four factors and three viewport/DPR combinations: 96 states
and 3,199 pages. Admitted images are local synthetic valid PNG fixtures and must
decode; no remote resource is fetched. Assertions include six exact token values,
fixed physical Stage margins, visible controls, no band overlap or scroll, and no
spurious image-error placeholder. Screenshots: `evidence/display-v1/scale-*.png`.

## Placement: regions-v2

Default placements remain notify → toast, media/video → stage and all other types
→ card. half is a deprecated alias normalized to card in acknowledgements and
frames. Geometry and CSS remain image-owned; MCP accepts named placement only.

Header keeps clock/weather, Main is x60–1020, y440–1440, and Footer holds
forecast/tides at y1440–1860. One content-sized foreground occupies Main. A newer
accepted foreground retires the previous one, including another publisher's,
as owner display policy. Clear, expiry, reconnect and retries never resurrect
it. The server retires atomically with audit; the renderer also enforces the
same lifecycle for direct previews. Retry with the same idempotency key returns
the original acknowledgement without reclaiming foreground.

Stage uses Main+Footer with an image-owned compact Header strip. The ordinary
Footer returns when Stage ends; former foreground content does not. Quiet/sleep
hides all content without waking the Mirror. Old legacy pushed cards and the
wordmark are hidden while a typed foreground is active.

Toasts have a separate lane of at most three. The physical lane is cols 6–12 (x470–1020), y460–700. It reserves space above foreground
rather than overlaying it or the Header. Attention orders toasts only. The oldest
toast retires on overflow, including when the owner scale means fewer than three
fit the fixed-height lane. Text never shrinks: foreground pages, and notices clamp
to the available lines. Owner text scaling and monotonic TTL survive reflow.

The face reports X-LumenOS-Layout: regions-v2 to the fixed local web bridge. The
bridge relays that named value over the kernel-authenticated Unix path. State
advertises layout:regions-v2 only with a fresh matching heartbeat; old/missing
heartbeats clear it. This remains within the documented trusted-local HTTP
boundary, not isolation from arbitrary local applications.

The companion image's services/lumenos-control/host/demo-display.py exercises
real curl + MCP over pinned TLS with synthetic data; --include-stage opts into
Stage. Device calls and registration remain owner-controlled.

Evidence: evidence/regions-v2 contains 24 maximum-content foreground/toast cases
at all four owner scales. tests/regions-browser.py checks Header/Footer visibility,
non-overlap, text visibility and retirement. The Stage/card/toast matrices cover
288 type/scale/viewport states; half has exact schema alias coverage. Earlier
stack/half-takeover screenshots are historical and no longer describe behavior.
