/* LumenOS UI — portrait mirror display.
 *
 * Scene (day/sunset/night) and wake/sleep are driven by the sensors via two
 * small JSON files the UI polls (written by lumenos-ui-state.py and the
 * conditions fetcher). Everything degrades gracefully: no files -> time-of-day
 * scene, unavailable conditions, always awake. Arrow keys / horizontal drag give a
 * manual override for preview and for a person standing at the mirror.
 *
 *   ./state.json       {scene, awake, auto, light}   <- lumenos-ui-state.py
 *   ./conditions.json  {weather:{temp,desc,icon}, tide:{text,phase,loc}}  <- conditions fetcher
 *   ./cards.json       {cards:[{id,title,markdown,expires}]}  <- lumenos-push.py (other services push text)
 */
"use strict";
import {createDisplayBridge} from "./apps/display-bridge.js";
import {createCapabilityReporter,parseAssets} from "./apps/display-capabilities.js";
import {createAppShell} from "./apps/shell.js";
import {Icon, el} from "./apps/components.js";
import {renderMarkdown, liveCards} from "./apps/markdown.js";
import {forecastView} from "./apps/weather.js";
import {createFace,formatTime,formatDate} from "./apps/face.js";
import {createVoiceOverlay} from "./apps/voice-overlay.js";
import {createAckReporter} from "./apps/voice-ack.js";
import {createCardGate,PROTECTED_SELECTOR} from "./apps/card-gate.js";
import {postVoiceAck,createIndicatorPoller} from "./apps/voice-transport.js";
import {createClockOverlay,createClockAck,postClockAck} from "./apps/clock-overlay.js";
import {createSetupCard} from "./apps/setup-card.js";
import {createStage} from "./apps/stage.js";
import {createStageCards,appName} from "./apps/stage-card.js";
import {fetchMediaStatus} from "./apps/stage-status.js";
const byId = (id) => document.getElementById(id);
const root = document.documentElement;
const screen = byId("screen");

const SCENES = ["day", "sunset", "night"];
const LOGO = {
  day: "logos/LumenOS-daybreak.svg",
  sunset: "logos/LumenOS-sunwash.svg",
  night: "logos/LumenOS-quiet-white.svg",
};
let current = "day";
let auto = true;            // follow the ambient-light sensor
let manualUntil = 0;        // epoch ms: suspend auto after a manual action
const apps = createAppShell({fullHost:byId("fullApp"),onScene:cycle,
  onSettings:()=>{ location.href="settings.html"; }});
apps.mountHome({weather:byId("weather"),tides:byId("tideWidget")});
const agentHost=byId('agentDisplay');let displayBridge;
let face=null;
// The placed foreground card goes to the voice ACK reporter (created below), which confirms its paint.
let cardSink=()=>{};
const agentDisplay=apps.attachDisplay({host:agentHost,onDismiss:(publisher,id)=>displayBridge?.dismiss(publisher,id),onGeometry:(g)=>face?.onGeometry(g),onCard:(card)=>cardSink(card)});
/* Owner-placed face (apps/face.js): DEFAULT until the image serves one; an invalid face also renders DEFAULT. */
face=createFace({root,screen,store:apps.store,display:agentDisplay,byId});
/* Voice (mirror-notes/voice-first-class-contract.md 1, 3): mic glyph + voice modal, ACKed after the paint. */
// Visible = the document is shown, the layer is in it, and this renderer does not know the panel is dark
// (state.json awake:false from pollState). Control is the authority on awake (contract 7.2); this only never claims more.
let displayAwake=true;
const protectedOpen=()=>!!document.querySelector(PROTECTED_SELECTOR);
let ackCard=false,ackEpoch=false,ackStage=false;   // Explicit feed advertisement; old control keeps the legacy ACK shape.
const voiceAck=createAckReporter({send:(body)=>{postVoiceAck(body);},isVisible:()=>document.visibilityState!=='hidden'&&byId('voiceLayer').isConnected&&displayAwake,
  cardVisible:()=>!protectedOpen(),cardAccepted:()=>ackCard,stageAccepted:()=>ackStage,epochAccepted:()=>ackEpoch});
const voice=createVoiceOverlay({host:byId('voiceLayer'),reporter:voiceAck});
// The ringing clock alert and the voice modal cover the card: no card receipt while either is open.
const cardGate=createCardGate({reporter:voiceAck,isProtected:protectedOpen,observe:(sync)=>{
  const watch=new MutationObserver(sync);
  for(const id of ['clockLayer','voiceLayer'])watch.observe(byId(id),{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});}});
/* Full-screen app stage (apps/stage.js): a stage card is confirmed only once the layer has app content painted. */
let stageCards=null;
const stage=createStage({host:byId('stageLayer'),fetchStatus:()=>fetchMediaStatus(),onReady:(key)=>stageCards.ready(key),onDone:(key)=>stageCards.done(key)});
stageCards=createStageCards({stage,gate:cardGate,nameOf:(card)=>appName(agentDisplay.queue.snapshot().find(r=>r.publisher===card.publisher&&r.message.id===card.id)?.message)});
cardSink=(card)=>stageCards.card(card);
document.addEventListener('visibilitychange',()=>voiceAck.visibility());
// Light indicator poll (/api/display/indicator): 200 ms while the meter is live, 500 ms while thinking or armed (a
// wake must be drawn well inside control's 1.5 s ACK wait); off otherwise. The 1 s display poll always carries the
// same fields, so an armed mic is picked up from there and the fast poll starts on its own.
const VOICE_POLL={listening:200,thinking:500,armed:500};
/* Clock (mirror-notes/contracts/clock-v1.md): next-alarm glyph, timers panel and the protected ringing alert. */
const clockAck=createClockAck({send:(body)=>{postClockAck(body);},isVisible:()=>document.visibilityState!=='hidden'&&byId('clockLayer').isConnected&&displayAwake,
  isCurrent:(ref)=>clock.confirms(ref)});   // rechecked after paint and on every heartbeat
// "Hey Lumen" is offered as a way to stop only while the mic glyph says the wake word is actually listening.
const clock=createClockOverlay({host:byId('clockLayer'),reporter:clockAck,isVisible:()=>document.visibilityState!=='hidden'&&displayAwake,
  voiceReady:()=>!!document.querySelector('#voiceLayer .voice-glyph[data-kind="mic-listening"]:not([hidden])')});
document.addEventListener('visibilitychange',()=>clock.visibility());
const voicePoll=createIndicatorPoller({intervalFor:()=>VOICE_POLL[voice.activity()],onFeed:(feed)=>{voice.apply(feed);voicePoll.kick();}});
let savedSettings=null;
/* New-owner setup guidance (apps/setup-card.js): agent cards, legacy pages, the voice panel and sleep win. */
const setupCard=createSetupCard({host:byId("setupLayer"),blocked:()=>
  !byId("agentDisplay").hidden||!byId("cards").hidden||screen.classList.contains("asleep")||
  document.body.classList.contains("quiet-dark")||!!document.querySelector("#voiceLayer .voice-modal:not([hidden])")});
/* Images (media-v1): report what this renderer can draw; show images only while control says they are available. */
const capabilityReporter=createCapabilityReporter();
function applyCapabilities(feed){
  const assets=feed.ok?parseAssets(feed.assets):{images:false,galleries:false};
  agentDisplay.setCapabilities({imageAssets:assets.images,galleryAssets:assets.galleries});
  if(feed.ok)capabilityReporter.observe({challenge:feed.challenge,controlGeneration:feed.generation});
}
displayBridge=createDisplayBridge({onCapabilities:applyCapabilities,onStage:(value)=>stageCards.feed(value),onAck:(a)=>{ackCard=a.card===true;ackEpoch=a.epoch===true;ackStage=a.stage===true;voiceAck.epoch(ackEpoch?a.paint_epoch:null);},onClock:(feed)=>feed.ok?clock.apply(feed.clock,feed.started):clock.unavailable(),onSetup:(feed)=>feed.ok?setupCard.apply(feed.setup):setupCard.unavailable(),onVoice:(feed)=>{voice.apply(feed);voicePoll.kick();},surface:agentDisplay,onFace:(doc,tag)=>{face.apply(doc,tag);wordmarkSetting();fitFooter();},
  onGeneration:(generation)=>face.setGeneration(generation),onSettings:(settings)=>{
  if(settings&&typeof settings==='object'&&!Array.isArray(settings)){
    savedSettings=settings;root.style.setProperty('--text-scale',String(settings.textScale??1));root.setAttribute('data-text-scale',String(settings.textScale??1));clock.refit();apps.updateSettings({...readSettings(),...savedSettings});fitFooter();
  }
}});


/* Quiet hours (downtime) — read from Settings (localStorage in preview). During
   the window the display stays dark and motion must not wake it. On the real
   mirror lumenos-dim enforces the backlight; here we darken the UI. */
function readSettings() { try { const value=JSON.parse(localStorage.getItem("lumenos.settings") || "{}");return value&&typeof value==="object"&&!Array.isArray(value)?value:{}; } catch { return {}; } }

/* ---------- clock ---------- */
function greetingFor(h) {
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  if (h < 21) return "Good evening";
  return "Good night";
}
function tick() {
  agentDisplay.tick();
  setupCard.tick();
  const d = new Date();
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const t = `${(h % 12) || 12}:${m}`;
  for(const [id,text] of [["clock",formatTime(d,face.clockFormat())],["sleepClock",t],["greeting",greetingFor(h)],
    ["date",formatDate(d,face.dateStyle())]]){
    const node=byId(id);if(node.textContent!==text)node.textContent=text;
  }
  face.tick(d);
  agentDisplay.setContext({clock:t,weather:byId('weather').textContent.includes('unavailable')?'Weather unavailable':byId('weather').textContent.trim()});
}

/* ---------- ambient AI briefing (local LLM via lumenos-brief.py) ---------- */
async function pollBrief() {
  const b = await getJSON("brief.json");
  const el = byId("brief");
  if (b && b.ok && b.text) { el.textContent = b.text; el.classList.add("show"); }
  else { el.classList.remove("show"); }
  fitFooter();
}

/* ---------- scene ---------- */
function timeOfDayScene() {
  const h = new Date().getHours();
  if (h >= 7 && h < 17) return "day";
  if (h >= 17 && h < 20) return "sunset";
  return "night";
}

function applyScene(name) {
  if (!SCENES.includes(name)) return;
  current = name;
  if(root.getAttribute("data-scene")!==name)root.setAttribute("data-scene", name);
  if(screen.getAttribute("data-scene")!==name)screen.setAttribute("data-scene", name);
  if(byId("logo").getAttribute("src")!==LOGO[name])byId("logo").src = LOGO[name];
  if(apps.store.snapshot().scene!==name)apps.store.set({scene:name});
}

let wasAwake = true, greetTimer = null;
function setAwake(awake) {
  screen.classList.toggle("asleep", !awake);
  const knownAwake=awake!==false;
  if(knownAwake!==displayAwake){displayAwake=knownAwake;voiceAck.visibility();clock.visibility();}   // re-ACK at once on the flip
  if (awake && !wasAwake) greetWordmark();   // show the wordmark briefly on wake
  wasAwake = awake;
}
/* A server face's wordmark option supersedes settings.wordmark (spec 6.6, D8); without one, legacy behaviour. */
function wordmarkMode() { return face.wordmark() ?? ({...readSettings(),...(savedSettings||{})}.wordmark || "onwake"); }
function wordmarkSetting() { root.setAttribute("data-wordmark", wordmarkMode()); }
function greetWordmark() {
  if (wordmarkMode() !== "onwake") return;
  root.classList.add("greet");
  clearTimeout(greetTimer);
  greetTimer = setTimeout(() => root.classList.remove("greet"), 3500);
}

/* ---------- manual override (preview / at-mirror) ---------- */
function cycle(dir) {
  if(!agentHost.hidden){agentDisplay.next(dir);return;}
  const state=apps.store.snapshot();
  if(!state.awake||state.quiet)return false;
  if(apps.navigateApp(dir))return true;
  if(turnPage(dir))return true;                // pages first; scenes only when there is nothing to turn
  const i = (SCENES.indexOf(current) + dir + SCENES.length) % SCENES.length;
  manualUntil = Date.now() + 60_000;   // hold manual choice for 60s, then resume auto
  applyScene(SCENES[i]);
  updateChip();
}
// hook for gestures.js (in-browser hand-swipe) and any external controller
window.lumenos = { cycle, apps, scenes: SCENES, get current() { return current; } };
window.addEventListener("keydown", (e) => {
  if(e.target.closest?.("input,textarea,select,button,[contenteditable=true]"))return;
  if (e.key === "Escape"&&!agentHost.hidden){agentDisplay.close();return;}
  if (e.key === "ArrowRight") cycle(1);
  else if (e.key === "ArrowLeft") cycle(-1);
});
let dragX = null;
screen.addEventListener("pointerdown", (e) => { dragX = e.target.closest?.("input,textarea,select,button,[contenteditable=true]")?null:e.clientX; });
window.addEventListener("pointerup", (e) => {
  if (dragX === null) return;
  const dx = e.clientX - dragX; dragX = null;
  if (Math.abs(dx) > 55) cycle(dx < 0 ? 1 : -1);
});

/* ---------- sensor + conditions polling ---------- */
async function getJSON(url) {
  try {
    const r = await fetch(url + "?_=" + Date.now(), { cache: "no-store", signal:AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function pollState() {
  const st = await getJSON("state.json");
  const set = {...readSettings(),...(savedSettings||{})};
  apps.updateSettings(set);apps.updateState(st);renderForecast();fitFooter();
  const state=apps.store.snapshot();
  auto = !SCENES.includes(set.sceneMode) && (state.sensors.status==="unavailable" || st.auto!==false);
  if(SCENES.includes(set.sceneMode))applyScene(set.sceneMode);
  else if(auto && Date.now()>manualUntil)applyScene(state.sensors.status==="unavailable"?timeOfDayScene():state.scene);
  else if(state.scene!==current)apps.store.set({scene:current});
  const q={active:state.quiet,nightClock:set.quietHours?.nightClock===true,until:set.quietHours?.end};
  document.body.classList.toggle("quiet-dark", q.active && !q.nightClock);
  root.setAttribute("data-layout", set.displayStyle || "mirror");  // mirror (sparse/transparent) vs immersive
  face.layout(); fitFooter();            // the face places widgets in mirror only; immersive parks it (apps/face.js layout)
  wordmarkSetting();
  setAwake(state.awake);
  updateChip(st, q);
}

/* Conditions are re-read every minute once live. Until then (first boot, before Wi-Fi and the
   clock are up) every 15 s, so the face picks the weather up as soon as it is written. */
const CONDITIONS_LIVE_MS = 60_000, CONDITIONS_WAITING_MS = 15_000;
async function pollConditions() {
  try {
    const c = await getJSON("conditions.json");
    apps.updateConditions(c);
    refreshPages();
  } finally {
    setTimeout(pollConditions, apps.store.snapshot().conditionsStatus === "live" ? CONDITIONS_LIVE_MS : CONDITIONS_WAITING_MS);
  }
}

function updateChip(st, q) {
  const chip = byId("chip");
  const light = st && st.light != null ? ` · light ${st.light}` : "";
  const mode = Date.now() < manualUntil ? "manual" : (auto ? "auto" : "manual");
  const quiet = q && q.active ? ` · quiet→${q.until}` : "";
  chip.textContent = `${current}${light} · ${mode}${screen.classList.contains("asleep") ? " · asleep" : ""}${quiet}`;
}

/* ---------- pages: pushed cards (lumenos-push.py) plus a built-in weather page ----------
   One page shows at a time in the middle of the glass, starting with the first pushed card.
   Pages turn by themselves every PAGE_SECONDS. A left/right swipe, arrow key or drag turns
   the page at once (see cycle) and holds it for PAGE_HOLD_SECONDS before the timer resumes. */
const PAGE_SECONDS = 20, PAGE_HOLD_SECONDS = 60;
let cards = [], pages = [], pageId = null, pageKey = "", pageHeldUntil = 0;
function pageIndex() { return Math.max(0, pages.findIndex((page) => page.id === pageId)); }
function showPage() {
  const host = byId("cards");
  if (!pages.length) { host.hidden = true; host.replaceChildren(); root.removeAttribute("data-legacy-cards"); return; }
  const index = pageIndex(), page = pages[index];
  host.replaceChildren(...[
    page.title || page.image ? el("div", {class:"card-title"}, [page.image ? el("img", {src:page.image, alt:""}) : null, page.title]) : null,
    el("div", {class:"card-body"}, renderMarkdown(page.markdown, page.thumbs)),
    pages.length > 1 ? el("div", {class:"card-count"}, pages.map((_, i) => el("span", {class: i === index ? "on" : null}))) : null,
  ].filter(Boolean));
  host.hidden = false; root.setAttribute("data-legacy-cards", "shown");
}
/* The forecast lives in the bottom band (layout brief §5), not as a page in the middle field,
   which stays dark so the mirror is a mirror. Today's high/low sits under the temperature. */
let forecastKey = "";
function renderForecast() {
  const all = forecastView(apps.store.snapshot()), days = all.slice(0, face.forecastDays()), key = JSON.stringify(days);
  if (key === forecastKey) return;
  forecastKey = key;
  byId("forecast").replaceChildren(...days.map((d) => el("div", {class:"fc-day"}, [
    el("span", {class:"fc-name"}, d.day), el("span", {class:"fc-icon", "aria-hidden":"true"}, d.icon),
    el("span", {class:"fc-high"}, d.high), el("span", {class:"fc-low"}, d.low)])));
  const today = all.find((d) => d.day === "Today");
  byId("wxRange").textContent = today ? `H ${today.high}  L ${today.low}` : "";
}
/* Keep the footer inside its band: step through the fit levels in idle.css until it fits. Under a face
   (always, once app.js has booted) the face fits every container instead: see apps/face.js fit(). */
let fitKey = "";
function fitFooter() {
  if (face.plan) { face.fit([forecastKey, byId("tideWidget").textContent, byId("brief").textContent].join("|")); return; }
  const band = document.querySelector(".band-bottom");
  if (!band || !band.clientHeight) return;
  const key = [forecastKey, byId("tideWidget").textContent, root.getAttribute("data-text-scale"), innerWidth, innerHeight].join("|");
  if (key === fitKey) return;
  fitKey = key;
  for (let level = 0; level <= 7; level++) {
    if (level) band.setAttribute("data-fit", String(level)); else band.removeAttribute("data-fit");
    const box = band.getBoundingClientRect();
    const parts = [...band.children].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
    if (parts.every((r) => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5)) return;
  }
}
function refreshPages() {
  renderForecast();fitFooter();
  const next = [...cards].filter(Boolean), key = JSON.stringify(next);
  if (key === pageKey) return;
  pageKey = key; pages = next; showPage();
}
async function pollCards() { cards = liveCards(await getJSON("cards.json")); refreshPages(); }
function turnPage(dir, manual = true) {
  if (pages.length < 2) return false;
  if (manual) pageHeldUntil = Date.now() + PAGE_HOLD_SECONDS * 1000;
  pageId = pages[(pageIndex() + (dir < 0 ? -1 : 1) + pages.length) % pages.length].id;
  showPage();
  return true;
}

/* ---------- boot ---------- */
function boot() {
  if (new URLSearchParams(location.search).get("kiosk") === "1")
    document.body.classList.add("kiosk");
  // Development-only on-glass debug overlay (see debug.js). The packaged image
  // server redirects any query but kiosk=1&input=native, so it cannot load there.
  if (new URLSearchParams(location.search).get("debug") === "1")
    import("./debug.js").catch((error) => console.warn("[debug] overlay unavailable", error));
  tick(); setInterval(tick, 1000);
  document.fonts?.ready?.then(() => { fitKey = ""; face.refit(); fitFooter(); });
  addEventListener("resize", () => { fitKey = ""; face.refit(); fitFooter(); });
  applyScene(timeOfDayScene());
  face.apply(null, null);                // DEFAULT until /api/face answers (or for an image without faces)
  wordmarkSetting();
  greetWordmark();                       // one greeting on boot
  byId("appsButton").append(Icon("settings"));
  byId("appsButton").addEventListener("click",()=>apps.open("settings"));
  window.addEventListener("pagehide",()=>{capabilityReporter.stop();displayBridge.stop();voicePoll.stop();voiceAck.stop();clock.stop();apps.dispose();},{once:true});
  displayBridge.start();
  pollState(); setInterval(pollState, 2000);
  pollConditions();
  pollBrief(); setInterval(pollBrief, 60_000);
  pollCards(); setInterval(pollCards, 5000);
  setInterval(() => { if (Date.now() >= pageHeldUntil && apps.store.snapshot().awake) turnPage(1, false); }, PAGE_SECONDS * 1000);
}
boot();
