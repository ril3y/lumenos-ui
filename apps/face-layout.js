/* Face document validator and planner (spec 3.2 as amended by section 15). Pure: no DOM.
 * The server is authoritative; this is the renderer's second check. Same phases, codes and `at`
 * pointers as the core validator, pinned by tests/fixtures/face (tests/face-layout.test.js).
 * A refusal throws a FaceError {error, at}; the renderer then shows DEFAULT. */
import {CATALOG} from './face-catalog.js';
import {inRange} from './face-rules.js';
export class FaceError extends Error{constructor(error,at){super(error+(at?' at '+at:''));this.error=error;this.at=at;}}
const fail=(error,at)=>{throw new FaceError(error,at);};
const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const isInt=v=>typeof v==='number'&&Number.isInteger(v);
const HEX=/^#[0-9a-f]{6}$/,ID=/^[a-z][a-z0-9-]{0,23}$/;
const SLOTS=['agent-main','toasts'],MAX_BYTES=16384;
const enumOf=(...values)=>v=>values.includes(v);
const int=(min,max,step=1)=>v=>isInt(v)&&v>=min&&v<=max&&v%step===0;
const hex=v=>typeof v==='string'&&HEX.test(v);
// Exact-key object check in input key order; missing keys are reported in schema order.
function shape(value,at,spec,code='face_fields'){
  if(!isObj(value))fail(code,at);
  for(const key of Object.keys(value)){const path=at?at+'.'+key:key;if(!Object.hasOwn(spec,key))fail(code,path);const check=spec[key];
    if(typeof check==='function'){if(!check(value[key],path))fail(code,path);}else shape(value[key],path,check,code);}
  for(const key of Object.keys(spec))if(!Object.hasOwn(value,key))fail(code,at?at+'.'+key:key);
}
const nullOr=spec=>(v,at)=>v===null||(shape(v,at,spec),true);
const THEME={preset:enumOf('scene','warm','cool','amber','mono','custom'),colors:nullOr({ink:hex,soft:hex,accent:hex}),
  font:enumOf('manrope'),clockWeight:enumOf(200,250,300,400,500,600),tint:nullOr({color:hex,alphaPct:int(1,8)})};
const APP_ITEM={app:v=>typeof v==='string',opts:v=>isObj(v)};
const CONTAINER={id:v=>typeof v==='string'&&ID.test(v),x:int(60,900),y:int(60,1804),w:int(120,960),h:int(56,1800),z:int(0,20),
  mode:enumOf('stack','cycle'),align:enumOf('start','center','end'),cycle:nullOr({dwellS:int(3,600),crossfadeMs:int(0,2000,100)}),
  visibility:{when:enumOf('always','presence'),holdS:int(5,3600),fadeInMs:int(0,10000,100),fadeOutMs:int(0,10000,100),onUnknown:enumOf('show','hide')},
  apps:(v,at)=>Array.isArray(v)&&v.length>=1&&v.length<=6&&(v.forEach((a,j)=>shape(a,`${at}[${j}]`,APP_ITEM)),true)};
const ROOT={schema:v=>v===1,canvas:{w:v=>v===1080,h:v=>v===1920},theme:THEME,
  containers:(v,at)=>Array.isArray(v)&&v.length>=2&&(v.forEach((c,i)=>shape(c,`${at}[${i}]`,CONTAINER)),true)};
const OPTS={clock:{size:enumOf('display','hero','title'),format:enumOf('locale','12h','24h')},greeting:{},date:{style:enumOf('long','short')},
  brief:{lines:int(1,3)},'weather-now':{showRange:v=>typeof v==='boolean',showDescription:v=>typeof v==='boolean'},forecast:{days:int(3,5)},
  tides:{showCurve:v=>typeof v==='boolean'},wordmark:{show:enumOf('onwake','always','never')},'agent-main':{},toasts:{max:int(1,3)},'keep-clear':{}};

// Python json.dumps(sort_keys=True, separators=(',',':')) byte length (ensure_ascii: non-ASCII as \uXXXX).
export function canonicalJSON(value){
  if(Array.isArray(value))return '['+value.map(canonicalJSON).join(',')+']';
  if(isObj(value))return '{'+Object.keys(value).sort().map(k=>canonicalJSON(k)+':'+canonicalJSON(value[k])).join(',')+'}';
  if(typeof value==='string')return JSON.stringify(value).replace(/[\u0080-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  return JSON.stringify(value)??'null';
}
export function luminance(color){
  const c=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
  return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];
}
const app=name=>CATALOG.apps[name];
export const minW=a=>{const c=app(a.app);return a.app==='forecast'?c.minWPerDay*a.opts.days:typeof c.minW==='number'?c.minW:c.minW[a.opts.size];};
export const minH=(a,scale)=>{const c=app(a.app),m=a.app==='clock'?c.minH[a.opts.size]:c.minH;return m[String(scale)];};
export const droppedAt=(a,scale)=>{const d=app(a.app).dropAtScale;return d!==null&&d<=scale;};
const kindOf=c=>{const name=c.apps[0].app;return SLOTS.includes(name)?'slot':app(name)?.role==='guide'?'guide':'box';};
const holds=(c,name)=>c.apps.some(a=>a.app===name);
export const intersects=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

/** Validate a face document (schema 1 or 2). Returns a frozen plan; throws FaceError {error, at}.
 *  A schema-1 document is migrated in memory to schema 2 (one Home page, no rules: face-pages spec section 1).
 *  plan.pages[i] = {id, name, containers, boxes, guides, warnings, lanes}; plan.boxes/guides/warnings/lanes are
 *  Home's (pages[0]), so a single-page caller sees the schema-1 plan unchanged. */
export function normalizeFace(doc){
  let text;try{text=canonicalJSON(doc);}catch{fail('face_fields','');}
  if(!(isObj(doc)&&doc.schema===1))return normalizeFace2(doc,text);   // README: only the integer 1 takes the schema-1 phases
  if(text.length>MAX_BYTES)fail('face_too_large','');                                   // 1 size (ASCII after escaping)
  shape(doc,'',ROOT);                                                                    // 2 fields
  checkContainers(doc.containers,'');
  checkTheme(doc.theme);
  const face=migrate(doc);
  return plan(face,true);
}

/* Phases 3-14 for one container list; `base` prefixes every at (`pages[1].` for schema 2). */
function checkContainers(cs,base){
  const each=fn=>cs.forEach((c,i)=>c.apps.forEach((a,j)=>fn(c,i,a,j))),C=i=>`${base}containers[${i}]`;
  each((c,i,a,j)=>{if(!Object.hasOwn(CATALOG.apps,a.app))fail('face_app_unknown',`${C(i)}.apps[${j}].app`);}); // 3
  each((c,i,a,j)=>shape(a.opts,`${C(i)}.apps[${j}].opts`,OPTS[a.app],'face_option_invalid'));               // 4
  const ids=new Set();cs.forEach((c,i)=>{if(ids.has(c.id))fail('face_id_duplicate',`${C(i)}.id`);ids.add(c.id);}); // 5
  if(cs.length>12||cs.reduce((n,c)=>n+c.apps.length,0)>24)fail('face_limit',base+'containers');                 // 6
  const placed=new Set();each((c,i,a,j)=>{if(app(a.app).role==='guide')return;                                       // 7
    if(placed.has(a.app))fail('face_app_duplicate',`${C(i)}.apps[${j}].app`);placed.add(a.app);});
  // 8, in the server/editor order: each slot or guide container's shape first, then the required slots.
  cs.forEach((c,i)=>{if(!c.apps.some(a=>SLOTS.includes(a.app)||app(a.app).role==='guide'))return;const at=C(i);
    if(c.apps.length!==1)fail('face_slot_invalid',at+'.apps');if(c.mode!=='stack')fail('face_slot_invalid',at+'.mode');
    if(c.cycle!==null)fail('face_slot_invalid',at+'.cycle');if(c.visibility.when!=='always')fail('face_slot_invalid',at+'.visibility.when');});
  for(const name of SLOTS)if(!placed.has(name))fail(base?'face_page_slot_missing':'face_slot_invalid',base+'containers');
  cs.forEach((c,i)=>{if(c.x+c.w>1020)fail('face_rect_invalid',`${C(i)}.w`);if(c.y+c.h>1860)fail('face_rect_invalid',`${C(i)}.h`);}); // 9
  cs.forEach((c,i)=>{const at=C(i);                                                                                     // 10
    if(holds(c,'agent-main')){if(c.w<600)fail('face_rect_invalid',at+'.w');if(c.h<480)fail('face_rect_invalid',at+'.h');}
    if(holds(c,'toasts')){if(c.w<480||c.w>960)fail('face_rect_invalid',at+'.w');if(c.h<120||c.h>480)fail('face_rect_invalid',at+'.h');}});
  const ordinary=cs.map((c,i)=>[c,i]).filter(([c])=>kindOf(c)==='box');                                            // 11
  ordinary.forEach(([c,i],k)=>{if(ordinary.slice(0,k).some(([b])=>intersects(b,c)))fail('containers_overlap',C(i));});
  cs.forEach((c,i)=>{if(c.w<Math.max(...c.apps.map(minW)))fail('face_too_small',`${C(i)}.w`);});                     // 12
  cs.forEach((c,i)=>{const need=c.mode==='cycle'?Math.max(...c.apps.map(a=>minH(a,1.5))):                          // 13
    (a=>a?minH(a,1.5):0)(c.apps.find(a=>!droppedAt(a,1.5)));if(c.h<need)fail('face_too_small',`${C(i)}.h`);});
  cs.forEach((c,i)=>{const at=C(i);                                                                                     // 14
    if(c.mode==='cycle'){if(c.cycle===null)fail('face_timing',at+'.cycle');if(c.apps.length<2)fail('face_timing',at+'.apps');}
    else if(c.cycle!==null)fail('face_timing',at+'.cycle');});
}
function checkTheme(t){
  if((t.preset==='custom')!==(t.colors!==null))fail('face_fields','theme.colors');                                   // 15
  if(t.colors)for(const [k,floor]of [['ink',0.30],['soft',0.175],['accent',0.175]])if(luminance(t.colors[k])<floor)fail('face_contrast','theme.colors.'+k); // 16
  if(t.tint&&luminance(t.tint.color)*t.tint.alphaPct/100>0.004)fail('face_tint','theme.tint');                       // 17
}

/* Schema 2 (face-pages spec section 1 + 8.5; tests/fixtures/face/README.md "Schema-2 validation phases"). */
export const MAX_BYTES_2=49152,MAX_PAGES=6,MAX_WINDOWS=12,MAX_TOTAL_CONTAINERS=60,MAX_TOTAL_PLACEMENTS=90;
export const DEFAULT_RULES=Object.freeze({sleep:{enabled:false,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},
  windows:[],motion:{page:null,holdS:60,fadeInMs:600,fadeOutMs:1500}});
const TIME=/^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const str=v=>typeof v==='string',arr=v=>Array.isArray(v),bool=v=>typeof v==='boolean';
// Phase 2 shapes: what later phases own (page count, id pattern, name content, windows count, time pattern, day
// items) is only typed here.
const PAGE={id:str,name:str,containers:(v,at)=>arr(v)&&v.length>=2&&(v.forEach((c,i)=>shape(c,`${at}[${i}]`,CONTAINER)),true)};
const WINDOW={page:str,start:str,end:str,days:arr};
const RULES={sleep:{enabled:bool,start:str,end:str,days:arr,wakeOnMotion:bool},
  windows:(v,at)=>arr(v)&&(v.forEach((w,i)=>shape(w,`${at}[${i}]`,WINDOW)),true),
  motion:{page:v=>v===null||str(v),holdS:int(5,3600),fadeInMs:int(0,5000,100),fadeOutMs:int(0,5000,100)}};
const ROOT2={schema:v=>v===2,canvas:{w:v=>v===1080,h:v=>v===1920},theme:THEME,
  pages:(v,at)=>arr(v)&&(v.forEach((p,i)=>shape(p,`${at}[${i}]`,PAGE)),true),rules:RULES};
/** 1-24 code points; no C0/C1 controls, U+2028/2029 or lone surrogates; not only spaces. */
export function pageNameOk(name){
  const points=[...name];
  return points.length>=1&&points.length<=24&&points.some(c=>c!==' ')&&points.every(c=>{const n=c.codePointAt(0);
    return !(n<=0x1f||(n>=0x7f&&n<=0x9f)||n===0x2028||n===0x2029||(n>=0xd800&&n<=0xdfff));});
}

function normalizeFace2(doc,text){
  if(text.length>MAX_BYTES_2)fail('face_too_large','');                                  // 1 size
  shape(doc,'',ROOT2);                                                                    // 2 fields
  const pages=doc.pages;                                                                  // 3 pages
  if(pages.length===0)fail('face_home_required','pages');
  if(pages.length>MAX_PAGES)fail('face_limit','pages');
  if(pages[0].id!==HOME_ID)fail('face_home_required','pages[0].id');
  const seen=new Set();
  pages.forEach((p,i)=>{if(!ID.test(p.id))fail('face_page_invalid',`pages[${i}].id`);if(!pageNameOk(p.name))fail('face_page_invalid',`pages[${i}].name`);
    if(seen.has(p.id))fail('face_page_duplicate',`pages[${i}].id`);seen.add(p.id);});
  pages.forEach((p,i)=>checkContainers(p.containers,`pages[${i}].`));                   // 4 containers, page-major
  if(pages.reduce((n,p)=>n+p.containers.length,0)>MAX_TOTAL_CONTAINERS||                  // 5 totals
     pages.reduce((n,p)=>n+p.containers.reduce((m,c)=>m+c.apps.length,0),0)>MAX_TOTAL_PLACEMENTS)fail('face_limit','pages');
  checkTheme(doc.theme);                                                                  // 6 theme
  const r=doc.rules,targets=new Set(pages.slice(1).map(p=>p.id)),bad=at=>fail('face_rule_invalid',at);   // 7 rules
  const days=(v,at)=>{if(v.length===0)bad(at);const had=new Set();
    v.forEach((d,k)=>{if(!isInt(d)||d<0||d>6||had.has(d))bad(`${at}[${k}]`);had.add(d);});};
  const range=(x,at)=>{if(!TIME.test(x.start))bad(at+'.start');if(!TIME.test(x.end))bad(at+'.end');if(x.start===x.end)bad(at+'.end');days(x.days,at+'.days');};
  range(r.sleep,'rules.sleep');
  if(r.windows.length>MAX_WINDOWS)bad('rules.windows');
  r.windows.forEach((w,i)=>{const at=`rules.windows[${i}]`;if(!targets.has(w.page))bad(at+'.page');range(w,at);});
  if(r.motion.page!==null&&!pages.some(p=>p.id===r.motion.page))bad('rules.motion.page'); // any page, Home included (spec 8.9)
  return plan(structuredClone(doc),false);
}
export const HOME_ID='home';
/** Schema 1 -> schema 2 in memory (spec section 1 Migration). */
export function migrate(doc){
  if(doc?.schema===2)return structuredClone(doc);
  return {schema:2,canvas:structuredClone(doc.canvas),theme:structuredClone(doc.theme),
    pages:[{id:HOME_ID,name:'Home',containers:structuredClone(doc.containers)}],rules:structuredClone(DEFAULT_RULES)};
}

function pagePlan(page,base){
  const containers=page.containers.map((c,index)=>({...c,index,kind:kindOf(c)}));
  const slot=name=>containers.find(c=>holds(c,name)),rect=c=>({x:c.x,y:c.y,w:c.w,h:c.h,z:c.z,index:c.index});
  const guides=containers.filter(c=>c.kind==='guide'),boxes=containers.filter(c=>c.kind==='box'),toast=slot('toasts');
  const warnings=containers.filter(c=>c.kind!=='guide'&&guides.some(g=>intersects(g,c))).map(c=>({warning:'keep_clear_crossed',at:`${base}containers[${c.index}]`}));
  return Object.freeze({id:page.id,name:page.name,containers,boxes,guides,warnings,
    lanes:{main:rect(slot('agent-main')),toast:rect(toast),max:toast.apps[0].opts.max}});
}
function plan(doc,legacy){
  const colors=doc.theme.preset==='scene'?null:doc.theme.preset==='custom'?doc.theme.colors:CATALOG.presets[doc.theme.preset];
  const pages=doc.pages.map((p,i)=>pagePlan(p,legacy?'':`pages[${i}].`)),home=pages[0];
  const overlaps=legacy?[]:windowOverlaps(doc.rules.windows).map(j=>({warning:'window_overlap',at:`rules.windows[${j}]`}));
  return Object.freeze({face:doc,schema:legacy?1:2,theme:{...doc.theme,colors},pages,rules:doc.rules,
    page:id=>pages.find(p=>p.id===id)??home,
    containers:home.containers,boxes:home.boxes,guides:home.guides,warnings:[...pages.flatMap(p=>p.warnings),...overlaps],lanes:home.lanes});
}
/** Indices of windows that match some (day, minute) an earlier window also matches (the earlier one wins). */
function windowOverlaps(windows){
  const taken=new Uint8Array(7*1440),out=[];
  windows.forEach((w,j)=>{let hit=false;const mine=[];
    for(let d=0;d<7;d++)for(let m=0;m<1440;m++)if(inRange(w,d,m)){const k=d*1440+m;if(taken[k])hit=true;mine.push(k);}
    for(const k of mine)taken[k]=1;if(hit)out.push(j);});
  return out;
}

/** Fit (spec 6.2) for one scale. measures: {[boxId]: [height px of each app in order, gaps included]}; a box
 *  without measures only gets the scale drops. Type never shrinks: step 1 drops dropAtScale apps, step 3
 *  drops trailing stack apps until the rest fit, step 4 clamps (the first remaining app always stays). */
export function planFit(p,scale,measures={}){
  const out={};
  for(const box of p.boxes){
    const byScale=box.apps.filter(a=>droppedAt(a,scale)).map(a=>a.app),trailing=[];
    const heights=measures[box.id];
    if(box.mode==='stack'&&Array.isArray(heights)){
      const kept=box.apps.map((a,i)=>[a.app,heights[i]??0]).filter(([name])=>!byScale.includes(name));
      while(kept.length>1&&kept.reduce((n,[,h])=>n+h,0)>box.h+0.5)trailing.unshift(kept.pop()[0]);
    }
    out[box.id]={byScale,trailing,dropped:[...byScale,...trailing]};
  }
  return out;
}
