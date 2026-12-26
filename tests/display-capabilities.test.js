// Renderer support evidence (media-v1). node --test tests/display-capabilities.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCapabilityReporter,parseChallenge,parseAssets,MIN_INTERVAL_MS} from '../apps/display-capabilities.js';

const C=(id='c'.repeat(32))=>({schema:1,id,expires_in_ms:2500});
function rig(status=200){
  const sent=[];let t=0;
  const r=createCapabilityReporter({post:async b=>{sent.push(b);return typeof status==='function'?status(b):status;},now:()=>t,generation:()=>'f'.repeat(32)});
  return {r,sent,advance:ms=>{t+=ms;}};
}

test('echoes a fresh challenge with code support, strictly increasing seq, once per 2 s', async () => {
  const {r,sent,advance}=rig();
  assert.equal(await r.observe({challenge:C('1'.repeat(32)),controlGeneration:'g1'}),'sent');
  assert.deepEqual(sent[0],{schema:1,renderer_generation:'f'.repeat(32),seq:1,challenge:'1'.repeat(32),
    supports:{image_v1:true,gallery_v1:true,clock_v1:true}});
  advance(500);assert.equal(await r.observe({challenge:C('2'.repeat(32)),controlGeneration:'g1'}),'too_soon');
  advance(MIN_INTERVAL_MS);assert.equal(await r.observe({challenge:C('2'.repeat(32)),controlGeneration:'g1'}),'sent');
  assert.equal(sent[1].seq,2);
  advance(MIN_INTERVAL_MS);assert.equal(await r.observe({challenge:C('2'.repeat(32)),controlGeneration:'g1'}),'used');
});

test('older control (no or malformed challenge) gets nothing', async () => {
  const {r,sent}=rig();
  for(const c of [undefined,null,{},{...C(),schema:2},{...C(),id:'C'.repeat(32)},{...C(),expires_in_ms:2501},{...C(),extra:1},{...C(),expires_in_ms:1.5}])
    assert.equal(await r.observe({challenge:c,controlGeneration:'g'}),'no_challenge',JSON.stringify(c));
  assert.equal(sent.length,0);
});

test('404 pauses until control generation changes; seq keeps advancing across outages', async () => {
  let code=404;const {r,sent,advance}=rig(()=>code);
  assert.equal(await r.observe({challenge:C('1'.repeat(32)),controlGeneration:'g1'}),'paused');
  advance(5000);assert.equal(await r.observe({challenge:C('2'.repeat(32)),controlGeneration:'g1'}),'paused');
  code=200;advance(5000);
  assert.equal(await r.observe({challenge:C('3'.repeat(32)),controlGeneration:'g2'}),'sent');
  assert.equal(sent.length,2);assert.equal(sent[1].seq,2);
});

test('parseAssets never invents availability', () => {
  assert.deepEqual(parseAssets({schema:1,images:true,galleries:true}),{images:true,galleries:true});
  assert.deepEqual(parseAssets({schema:1,images:false,galleries:true}),{images:false,galleries:false});
  for(const v of [null,undefined,{},{schema:2,images:true,galleries:true},{schema:1,images:1,galleries:true}])
    assert.deepEqual(parseAssets(v),{images:false,galleries:false});
  assert.equal(parseChallenge(C('a'.repeat(32))),'a'.repeat(32));
});

test('a 404 from an old control life never pauses the newer one observed while it was in flight (code-lulu b1d3f1a)', async () => {
  let release;const {r,sent,advance}=rig(()=>new Promise(res=>{release=res;}));
  const first=r.observe({challenge:C('1'.repeat(32)),controlGeneration:'old'});
  advance(MIN_INTERVAL_MS);
  assert.equal(await r.observe({challenge:C('2'.repeat(32)),controlGeneration:'new'}),'busy');
  release(404);assert.equal(await first,'paused');
  advance(MIN_INTERVAL_MS);
  assert.equal(await (async()=>{const p=r.observe({challenge:C('3'.repeat(32)),controlGeneration:'new'});release(200);return p;})(),'sent');
  assert.equal(sent.at(-1).challenge,'3'.repeat(32));
  advance(MIN_INTERVAL_MS);
  assert.equal(await r.observe({challenge:C('4'.repeat(32)),controlGeneration:'old'}),'paused');   // the old life stays paused
});
