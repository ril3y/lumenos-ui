import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {normalizeFace,planFit,FaceError,luminance,canonicalJSON} from '../apps/face-layout.js';
import {DEFAULT_FACE,defaultFace} from '../apps/face-default.js';
import {CATALOG} from '../apps/face-catalog.js';
const dir=new URL('./fixtures/face/',import.meta.url);
const read=name=>fs.readFileSync(new URL(name,dir));
const json=name=>JSON.parse(read(name));
const pointer=path=>path.slice(1).split('/').map(p=>p.replace(/~1/g,'/').replace(/~0/g,'~'));
function patch(doc,ops){
  for(const op of ops){
    assert.ok(['add','remove','replace'].includes(op.op),op.op);
    const keys=pointer(op.path),last=keys.pop(),parent=keys.reduce((v,k)=>v[Array.isArray(v)?Number(k):k],doc);
    if(Array.isArray(parent)){const i=last==='-'?parent.length:Number(last);
      if(op.op==='add')parent.splice(i,0,op.value);else if(op.op==='remove')parent.splice(i,1);else parent[i]=op.value;}
    else if(op.op==='remove')delete parent[last];else parent[last]=op.value;
  }
  return doc;
}
const refusal=doc=>{try{normalizeFace(doc);}catch(e){assert.ok(e instanceof FaceError,String(e));return {error:e.error,at:e.at};}return null;};

test('fixture copy is byte-identical to the manifest (I1)',()=>{
  const lines=read('MANIFEST.sha256').toString().trim().split('\n');
  const listed=lines.map(l=>l.split(/\s+/)[1]).sort();
  const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(d+e.name+'/').map(x=>e.name+'/'+x):[e.name]);
  assert.deepEqual(walk(dir.pathname).filter(n=>n!=='MANIFEST.sha256').sort(),listed);
  for(const line of lines){const [hash,name]=line.split(/\s+/);assert.equal(crypto.createHash('sha256').update(read(name)).digest('hex'),hash,name);}
});

test('face-default.js and face-catalog.js equal the fixtures',()=>{
  assert.deepEqual(DEFAULT_FACE,json('valid/default.json'));assert.deepEqual(defaultFace(),json('valid/default.json'));
  assert.deepEqual(JSON.parse(JSON.stringify(CATALOG)),json('catalog.json'));
});

test('valid fixtures normalize; keep-clear warnings are exactly as specified',()=>{
  const d=normalizeFace(json('valid/default.json'));
  assert.deepEqual(d.warnings,[{warning:'keep_clear_crossed',at:'containers[2]'}]);
  assert.deepEqual(d.boxes.map(b=>b.id),['wordmark','now','weather','footer']);assert.deepEqual(d.guides.map(g=>g.id),['keep-clear']);
  assert.deepEqual(d.lanes,{main:{x:60,y:440,w:960,h:1000,z:0,index:0},toast:{x:470,y:460,w:550,h:240,z:3,index:5},max:3});
  assert.equal(d.theme.colors,null);
  const c=normalizeFace(json('valid/cycle-motion.json'));
  assert.deepEqual(c.warnings,[]);assert.deepEqual(c.lanes.toast,{x:60,y:1196,w:960,h:240,z:2,index:c.lanes.toast.index});
  assert.deepEqual(c.theme.colors,CATALOG.presets.amber);
});

test('every invalid vector gives exactly its {error, at}',()=>{
  const names=fs.readdirSync(new URL('invalid/',dir)).filter(n=>n.endsWith('.json')).sort();
  assert.ok(names.length>=27,names.length);
  for(const name of names){
    const vector=json('invalid/'+name);assert.equal(vector.base,'default');
    assert.deepEqual(refusal(patch(json('valid/default.json'),vector.patch)),vector.expect,name);
  }
});

test('bounds: each integer field at min/max passes and one past refuses; bools and non-integers never pass as ints',()=>{
  const fields=[['/containers/2/x',60,null,'containers[2].x'],['/containers/2/z',0,20,'containers[2].z'],
    ['/containers/2/visibility/holdS',5,3600,'containers[2].visibility.holdS'],['/containers/2/visibility/fadeOutMs',0,10000,'containers[2].visibility.fadeOutMs']];
  for(const [path,min,max,at]of fields){
    for(const ok of [min,max].filter(v=>v!==null))assert.equal(refusal(patch(defaultFace(),[{op:'replace',path,value:ok}])),null,path+ok);
    const step=path.endsWith('Ms')?100:1;
    for(const bad of [min-step,max===null?null:max+step,true,1.5,'60',null].filter(v=>v!==null||path.endsWith('x')))
      assert.deepEqual(refusal(patch(defaultFace(),[{op:'replace',path,value:bad}])),{error:'face_fields',at},path+String(bad));
  }
  const tint=v=>refusal(patch(defaultFace(),[{op:'replace',path:'/theme/tint',value:v}]));
  assert.equal(tint({color:'#000000',alphaPct:8}),null);
  assert.deepEqual(tint({color:'#000000',alphaPct:9}),{error:'face_fields',at:'theme.tint.alphaPct'});
  assert.deepEqual(tint({color:'#000000',alphaPct:0}),{error:'face_fields',at:'theme.tint.alphaPct'});
  assert.deepEqual(tint({color:'#00000G',alphaPct:1}),{error:'face_fields',at:'theme.tint.color'});
  const cycle=v=>refusal(patch(defaultFace(),[{op:'replace',path:'/containers/4/mode',value:'cycle'},{op:'replace',path:'/containers/4/cycle',value:v}]));
  assert.equal(cycle({dwellS:3,crossfadeMs:2000}),null);assert.equal(cycle({dwellS:600,crossfadeMs:0}),null);
  assert.deepEqual(cycle({dwellS:601,crossfadeMs:0}),{error:'face_fields',at:'containers[4].cycle.dwellS'});
  assert.deepEqual(cycle({dwellS:5,crossfadeMs:2100}),{error:'face_fields',at:'containers[4].cycle.crossfadeMs'});
  assert.deepEqual(cycle({dwellS:5,crossfadeMs:450}),{error:'face_fields',at:'containers[4].cycle.crossfadeMs'});
  for(const bad of [null,[],'face',1])assert.deepEqual(refusal(bad),{error:'face_fields',at:''});
  assert.deepEqual(refusal({...defaultFace(),schema:3}),{error:'face_fields',at:'schema'});
  assert.deepEqual(refusal({...defaultFace(),schema:2}),{error:'face_fields',at:'containers'},'schema 2 has pages, not containers');
});

test('section 15 rules: guides may overlap anything, slots may overlap, any number of guides',()=>{
  const guide=(id,x,y)=>({id,x,y,w:120,h:56,z:0,mode:'stack',align:'start',cycle:null,visibility:{when:'always',holdS:30,fadeInMs:0,fadeOutMs:0,onUnknown:'show'},apps:[{app:'keep-clear',opts:{}}]});
  const doc=defaultFace();doc.containers.push(guide('kc-2',100,100),guide('kc-3',900,1500));
  const p=normalizeFace(doc);assert.equal(p.guides.length,3);
  assert.deepEqual(p.warnings.map(w=>w.at),['containers[2]','containers[4]']);
  const shared=defaultFace();shared.containers[4].x=60;assert.equal(refusal(shared),null,'shared edges are fine');
  assert.deepEqual(refusal(patch(defaultFace(),[{op:'replace',path:'/containers/4/y',value:400}])),{error:'containers_overlap',at:'containers[4]'});
  assert.deepEqual(refusal(patch(defaultFace(),[{op:'replace',path:'/containers/2/apps/0/app',value:'keep-clear'}])),{error:'face_option_invalid',at:'containers[2].apps[0].opts.size'});
});

test('size cap counts canonical bytes like Python ensure_ascii',()=>{
  assert.equal(canonicalJSON({b:1,a:'é'}),'{"a":"\\u00e9","b":1}');
  const doc=defaultFace();doc.theme.pad='x'.repeat(14000);assert.deepEqual(refusal(doc),{error:'face_fields',at:'theme.pad'});
  doc.theme.pad='é'.repeat(3000);assert.deepEqual(refusal(doc),{error:'face_too_large',at:''});
});

test('WCAG luminance against known values',()=>{
  assert.equal(luminance('#000000'),0);assert.equal(luminance('#ffffff'),1);
  assert.ok(Math.abs(luminance('#555555')-0.0908)<0.0005);assert.ok(Math.abs(luminance('#a9a6a0')-0.3825)<0.001);
});

test('planFit: drop order is dropAtScale, then trailing stack apps; the first app always stays',()=>{
  const p=normalizeFace(json('valid/default.json'));
  assert.deepEqual(planFit(p,1).now.dropped,[]);
  assert.deepEqual(planFit(p,1.25).now.dropped,['brief']);
  assert.deepEqual(planFit(p,1.5).now.dropped,['greeting','brief']);
  assert.deepEqual(planFit(p,1,{now:[129,77,49,91]}).now.trailing,[]);
  assert.deepEqual(planFit(p,1,{now:[129,77,200,91]}).now,{byScale:[],trailing:['date','brief'],dropped:['date','brief']});
  assert.deepEqual(planFit(p,1,{now:[500,77,49,91]}).now.trailing,['greeting','date','brief'],'clamp: the clock stays');
  const c=normalizeFace(json('valid/cycle-motion.json'));
  assert.deepEqual(planFit(c,1.5,{glance:[999,999,999]}).glance.trailing,[],'cycle boxes never drop for height');
});
