import test from 'node:test';
import assert from 'node:assert/strict';
import {presenceSignal,boxShown,fadeMs} from '../apps/face-presence.js';
import {sensorSnapshot} from '../apps/framework.js';
const at=40_000,record=extra=>({ts:40,awake:true,source:'camera',presenceStatus:'fresh',presenceAge:3,...extra});
const sig=(extra,hold=30)=>presenceSignal(sensorSnapshot(record(extra),at),hold);

test('tri-state: fresh live sensor gives present/absent; everything else is unknown',()=>{
  assert.equal(sig({}),'present');assert.equal(sig({presenceAge:31}),'absent');
  assert.equal(sig({ts:1}),'unknown','stale record');assert.equal(sig({source:'sim'}),'unknown','simulator');
  assert.equal(sig({presenceAge:null}),'unknown','null age');assert.equal(sig({presenceStatus:'stale'}),'unknown','no live heartbeat');
  assert.equal(sig({presenceStatus:undefined}),'unknown','sensors off: no status');
  assert.equal(presenceSignal(sensorSnapshot(null,at),30),'unknown');assert.equal(presenceSignal(undefined,30),'unknown');
});

test('hold boundary is inclusive',()=>{
  assert.equal(sig({presenceAge:30},30),'present');assert.equal(sig({presenceAge:30.01},30),'absent');
  assert.equal(sig({presenceAge:0},5),'present');
});

test('visibility formula: always, presence, unknown policy; quiet, sleep, Stage and yield hide',()=>{
  const always={when:'always',onUnknown:'hide'},presence={when:'presence',onUnknown:'show'},strict={when:'presence',onUnknown:'hide'};
  assert.equal(boxShown(always,{signal:'absent'}),true);
  assert.equal(boxShown(presence,{signal:'present'}),true);assert.equal(boxShown(presence,{signal:'absent'}),false);
  assert.equal(boxShown(presence,{signal:'unknown'}),true,'fail-bright');assert.equal(boxShown(strict,{signal:'unknown'}),false);
  for(const hide of [{awake:false},{quiet:true},{stage:true},{yielded:true}])assert.equal(boxShown(always,{signal:'present',...hide}),false,JSON.stringify(hide));
});

test('--fade-ms is fadeInMs when showing and fadeOutMs when hiding',()=>{
  const v={fadeInMs:1500,fadeOutMs:3000};assert.equal(fadeMs(v,true),'1500ms');assert.equal(fadeMs(v,false),'3000ms');
});
