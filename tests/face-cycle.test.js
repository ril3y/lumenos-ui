import test from 'node:test';
import assert from 'node:assert/strict';
import {initialCycle,step} from '../apps/face-cycle.js';
const run=(s,now,available,paused=false)=>step(s,now,available,paused,5);

test('dwell: advances every dwellS and wraps',()=>{
  let s=run(initialCycle(),0,[true,true,true]);assert.deepEqual(s,{index:0,since:0,paused:false});
  s=run(s,4999,[true,true,true]);assert.equal(s.index,0);
  s=run(s,5000,[true,true,true]);assert.deepEqual(s,{index:1,since:5000,paused:false});
  s=run(s,10000,[true,true,true]);assert.equal(s.index,2);s=run(s,15000,[true,true,true]);assert.equal(s.index,0);
});

test('skips apps with no data; a lone app stays; the current app losing data moves on at once',()=>{
  let s=run(initialCycle(),0,[false,true,true]);assert.equal(s.index,1);
  s=run(s,5000,[false,true,false]);assert.deepEqual(s,{index:1,since:5000,paused:false});
  s=run(s,6000,[true,false,false]);assert.deepEqual(s,{index:0,since:6000,paused:false});
});

test('all empty stays dark, then starts when data arrives',()=>{
  let s=run(initialCycle(),0,[false,false]);assert.equal(s.index,-1);
  s=run(s,9000,[false,false]);assert.equal(s.index,-1);
  s=run(s,10000,[false,true]);assert.deepEqual(s,{index:1,since:10000,paused:false});
});

test('hold pauses and resumes in place with a fresh dwell; sleep restarts at the first app on wake',()=>{
  let s=run(initialCycle(),0,[true,true,true]);s=run(s,5000,[true,true,true]);
  s=run(s,7000,[true,true,true],'hold');assert.equal(s.paused,'hold');
  s=run(s,30000,[true,true,true],'hold');assert.equal(s.index,1);
  s=run(s,31000,[true,true,true]);assert.deepEqual(s,{index:1,since:31000,paused:false});
  s=run(s,36000,[true,true,true]);assert.equal(s.index,2);
  s=run(s,37000,[true,true,true],'sleep');s=run(s,38000,[true,true,true],'hold');assert.equal(s.paused,'sleep','sleep dominates');
  s=run(s,90000,[true,true,true]);assert.deepEqual(s,{index:0,since:90000,paused:false});
  s=run(s,91000,[false,true,true],'sleep');s=run(s,92000,[false,true,true]);assert.equal(s.index,1,'wake skips an empty first app');
});
