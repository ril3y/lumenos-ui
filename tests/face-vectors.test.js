/* Shared schema-2 vectors (tests/fixtures/face, copied byte-for-byte from the core repo): validator parity on
 * pages/invalid, normalization of pages/migrated, warnings, and page selection on every rules/*.json case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeFace,migrate,FaceError,canonicalJSON} from '../apps/face-layout.js';
import {activePage,localClock} from '../apps/face-rules.js';
const dir=new URL('./fixtures/face/',import.meta.url);
const json=name=>JSON.parse(fs.readFileSync(new URL(name,dir)));
const list=sub=>fs.readdirSync(new URL(sub,dir)).filter(n=>n.endsWith('.json')).sort();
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

test('every schema-2 refusal vector gives exactly its {error, at}',()=>{
  const names=list('pages/invalid/');assert.ok(names.length>=71,names.length);
  for(const name of names){
    const v=json('pages/invalid/'+name);
    assert.deepEqual(refusal(patch(json(`pages/valid/${v.base}.json`),v.patch)),v.expect,name);
  }
});

test('valid schema-2 documents normalize; warnings as specified; limits is over 16 KiB and within 48 KiB',()=>{
  const three=normalizeFace(json('pages/valid/three-pages.json'));
  assert.deepEqual(three.warnings,[{warning:'keep_clear_crossed',at:'pages[0].containers[2]'}]);
  assert.deepEqual(three.pages.map(p=>p.id),['home','morning','hello']);
  const home=normalizeFace(json('pages/valid/motion-home.json'));assert.equal(home.face.rules.motion.page,'home'); // spec 8.9: Home may be the motion page
  assert.deepEqual(home.warnings,three.warnings);
  const limits=json('pages/valid/limits.json'),p=normalizeFace(limits);
  assert.equal(p.pages.length,6);assert.equal(canonicalJSON(limits).length,17711);
  assert.equal(p.pages.reduce((n,x)=>n+x.containers.length,0),60);
  for(const w of p.warnings)assert.match(w.warning,/^(keep_clear_crossed|window_overlap)$/);
});

test('every schema-1 valid fixture migrates to exactly pages/migrated/<name>.json',()=>{
  const names=list('valid/');assert.deepEqual(list('pages/migrated/'),names);
  for(const name of names){
    assert.deepEqual(migrate(json('valid/'+name)),json('pages/migrated/'+name),name);
    assert.deepEqual(normalizeFace(json('valid/'+name)).face,json('pages/migrated/'+name),name+' (normalizeFace)');
    assert.equal(refusal(json('pages/migrated/'+name)),null,name+' migrated form is valid schema 2');
  }
});

test('every rules vector: identical {page, asleep, why, nextLatch, nextBoundary}; localTime derives from epochS in tz',()=>{
  let n=0;
  for(const file of list('rules/')){
    const v=json('rules/'+file),base=json(v.face);
    for(const c of v.cases){
      const face={...base,rules:c.rules??v.rules??base.rules};
      const t=c.localTime,clock=localClock(t.epochS*1000,t.tz);
      assert.deepEqual([clock.day,clock.minute],[t.day,t.minute],`${file}: ${c.name}: day/minute from epochS in ${t.tz}`);
      assert.deepEqual(activePage(face,t,c.presence,c.latch),c.expect,`${file}: ${c.name}`);n++;
    }
  }
  assert.ok(n>=88,n);
});
