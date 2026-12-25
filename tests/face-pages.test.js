import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFace,migrate,DEFAULT_RULES,FaceError} from '../apps/face-layout.js';
import {defaultFace} from '../apps/face-default.js';

export function twoPages(){
  const home=defaultFace(),morning=defaultFace();
  morning.containers=morning.containers.filter(c=>['main','toasts','now'].includes(c.id));
  morning.containers.find(c=>c.id==='toasts').y=1196;
  return {schema:2,canvas:home.canvas,theme:home.theme,pages:[{id:'home',name:'Home',containers:home.containers},{id:'morning',name:'Morning',containers:morning.containers}],
    rules:{...structuredClone(DEFAULT_RULES),windows:[{page:'morning',start:'09:00',end:'10:00',days:[1,2,3,4,5]}]}};
}
const refusal=doc=>{try{normalizeFace(doc);}catch(e){assert.ok(e instanceof FaceError,String(e));return {error:e.error,at:e.at};}return null;};

test('schema 1 migrates in memory to one Home page with rules off (spec section 1 Migration)',()=>{
  const m=migrate(defaultFace());
  assert.deepEqual(m.pages.map(p=>[p.id,p.name]),[['home','Home']]);
  assert.deepEqual(m.rules,{sleep:{enabled:false,start:'22:30',end:'06:30',days:[0,1,2,3,4,5,6],wakeOnMotion:false},windows:[],motion:{page:null,holdS:60,fadeInMs:600,fadeOutMs:1500}});
  const p=normalizeFace(defaultFace());
  assert.equal(p.schema,1);assert.equal(p.face.schema,2);assert.equal(p.pages.length,1);
  assert.equal(p.page('home'),p.pages[0]);assert.equal(p.page('nope'),p.pages[0],'unknown page id resolves to Home');
  assert.deepEqual(p.lanes,p.pages[0].lanes);
});

test('schema 2: every page gets its own plan and lanes; warnings are prefixed by page',()=>{
  const p=normalizeFace(twoPages());
  assert.equal(p.schema,2);assert.deepEqual(p.pages.map(x=>x.id),['home','morning']);
  assert.deepEqual(p.page('morning').lanes.toast,{x:470,y:1196,w:550,h:240,z:3,index:2});
  assert.deepEqual(p.page('morning').boxes.map(b=>b.id),['now']);
  assert.deepEqual(p.warnings,[{warning:'keep_clear_crossed',at:'pages[0].containers[2]'}]);
});

test('schema 2: page and rule refusals use the new codes',()=>{
  const d=()=>twoPages();
  let x=d();x.pages[1].containers=x.pages[1].containers.filter(c=>c.id!=='toasts');
  assert.equal(refusal(x).error,'face_page_slot_missing');
  x=d();x.pages[1].id='home';assert.equal(refusal(x).error,'face_page_duplicate');
  x=d();x.rules.windows[0].page='home';assert.equal(refusal(x).error,'face_rule_invalid');
  x=d();x.rules.motion.page='gone';assert.equal(refusal(x).error,'face_rule_invalid');
  x=d();x.rules.sleep.start='24:00';assert.equal(refusal(x).error,'face_rule_invalid');
  x=d();x.pages.reverse();assert.ok(['face_home_required'].includes(refusal(x).error));
});
