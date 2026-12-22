/* Face document validator and planner (spec 3.2 as amended by section 15). Pure: no DOM.
 * The server is authoritative; this is the renderer's second check. Same phases, codes and `at`
 * pointers as the core validator, pinned by tests/fixtures/face (tests/face-layout.test.js).
 * A refusal throws a FaceError {error, at}; the renderer then shows DEFAULT. */
import {CATALOG} from './face-catalog.js';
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

/** Validate a face document. Returns a frozen plan; throws FaceError {error, at}. */
export function normalizeFace(doc){
  let text;try{text=canonicalJSON(doc);}catch{fail('face_fields','');}
  if(text.length>MAX_BYTES)fail('face_too_large','');                                   // 1 size (ASCII after escaping)
  shape(doc,'',ROOT);                                                                    // 2 fields
  const cs=doc.containers,each=fn=>cs.forEach((c,i)=>c.apps.forEach((a,j)=>fn(c,i,a,j)));
  each((c,i,a,j)=>{if(!Object.hasOwn(CATALOG.apps,a.app))fail('face_app_unknown',`containers[${i}].apps[${j}].app`);}); // 3
  each((c,i,a,j)=>shape(a.opts,`containers[${i}].apps[${j}].opts`,OPTS[a.app],'face_option_invalid'));               // 4
  const ids=new Set();cs.forEach((c,i)=>{if(ids.has(c.id))fail('face_id_duplicate',`containers[${i}].id`);ids.add(c.id);}); // 5
  if(cs.length>12||cs.reduce((n,c)=>n+c.apps.length,0)>24)fail('face_limit','containers');                          // 6
  const placed=new Set();each((c,i,a,j)=>{if(app(a.app).role==='guide')return;                                       // 7
    if(placed.has(a.app))fail('face_app_duplicate',`containers[${i}].apps[${j}].app`);placed.add(a.app);});
  // 8, in the server/editor order: each slot or guide container's shape first, then the required slots.
  cs.forEach((c,i)=>{if(!c.apps.some(a=>SLOTS.includes(a.app)||app(a.app).role==='guide'))return;const at=`containers[${i}]`;
    if(c.apps.length!==1)fail('face_slot_invalid',at+'.apps');if(c.mode!=='stack')fail('face_slot_invalid',at+'.mode');
    if(c.cycle!==null)fail('face_slot_invalid',at+'.cycle');if(c.visibility.when!=='always')fail('face_slot_invalid',at+'.visibility.when');});
  for(const name of SLOTS)if(!placed.has(name))fail('face_slot_invalid','containers');
  cs.forEach((c,i)=>{if(c.x+c.w>1020)fail('face_rect_invalid',`containers[${i}].w`);if(c.y+c.h>1860)fail('face_rect_invalid',`containers[${i}].h`);}); // 9
  cs.forEach((c,i)=>{const at=`containers[${i}]`;                                                                      // 10
    if(holds(c,'agent-main')){if(c.w<600)fail('face_rect_invalid',at+'.w');if(c.h<480)fail('face_rect_invalid',at+'.h');}
    if(holds(c,'toasts')){if(c.w<480||c.w>960)fail('face_rect_invalid',at+'.w');if(c.h<120||c.h>480)fail('face_rect_invalid',at+'.h');}});
  const ordinary=cs.map((c,i)=>[c,i]).filter(([c])=>kindOf(c)==='box');                                            // 11
  ordinary.forEach(([c,i],k)=>{if(ordinary.slice(0,k).some(([b])=>intersects(b,c)))fail('containers_overlap',`containers[${i}]`);});
  cs.forEach((c,i)=>{if(c.w<Math.max(...c.apps.map(minW)))fail('face_too_small',`containers[${i}].w`);});           // 12
  cs.forEach((c,i)=>{const need=c.mode==='cycle'?Math.max(...c.apps.map(a=>minH(a,1.5))):                          // 13
    (a=>a?minH(a,1.5):0)(c.apps.find(a=>!droppedAt(a,1.5)));if(c.h<need)fail('face_too_small',`containers[${i}].h`);});
  cs.forEach((c,i)=>{const at=`containers[${i}]`;                                                                      // 14
    if(c.mode==='cycle'){if(c.cycle===null)fail('face_timing',at+'.cycle');if(c.apps.length<2)fail('face_timing',at+'.apps');}
    else if(c.cycle!==null)fail('face_timing',at+'.cycle');});
  const t=doc.theme;if((t.preset==='custom')!==(t.colors!==null))fail('face_fields','theme.colors');                // 15
  if(t.colors)for(const [k,floor]of [['ink',0.30],['soft',0.175],['accent',0.175]])if(luminance(t.colors[k])<floor)fail('face_contrast','theme.colors.'+k); // 16
  if(t.tint&&luminance(t.tint.color)*t.tint.alphaPct/100>0.004)fail('face_tint','theme.tint');                       // 17
  return plan(structuredClone(doc));
}

function plan(doc){
  const containers=doc.containers.map((c,index)=>({...c,index,kind:kindOf(c)}));
  const slot=name=>containers.find(c=>holds(c,name)),rect=c=>({x:c.x,y:c.y,w:c.w,h:c.h,z:c.z,index:c.index});
  const guides=containers.filter(c=>c.kind==='guide'),boxes=containers.filter(c=>c.kind==='box');
  const toast=slot('toasts'),colors=doc.theme.preset==='scene'?null:doc.theme.preset==='custom'?doc.theme.colors:CATALOG.presets[doc.theme.preset];
  const warnings=containers.filter(c=>c.kind!=='guide'&&guides.some(g=>intersects(g,c))).map(c=>({warning:'keep_clear_crossed',at:`containers[${c.index}]`}));
  return Object.freeze({face:doc,theme:{...doc.theme,colors},containers,boxes,guides,warnings,
    lanes:{main:rect(slot('agent-main')),toast:rect(toast),max:toast.apps[0].opts.max}});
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
