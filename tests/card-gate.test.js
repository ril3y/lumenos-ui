import test from 'node:test';
import assert from 'node:assert/strict';
import {createCardGate} from '../apps/card-gate.js';
const CARD={publisher:'app_boo',id:'playing',revision:1,generation:'a'.repeat(32)};
test('card gate: a protected surface withdraws the card; its retirement hands it back as a new commit',()=>{
  const got=[];let covered=false,notify=null;
  const gate=createCardGate({reporter:{card:v=>got.push(v)},isProtected:()=>covered,observe:s=>{notify=s;}});
  gate.set(CARD);assert.deepEqual(got.at(-1),CARD);
  covered=true;notify();assert.equal(got.at(-1),null,'ring or voice modal opened');
  gate.set({...CARD,revision:2});assert.equal(got.at(-1),null,'a new revision under a cover is still withheld');
  covered=false;notify();assert.deepEqual(got.at(-1),{...CARD,revision:2});
  gate.set(null);assert.equal(got.at(-1),null);
});
test('card gate: a card set while already covered is withheld from the start',()=>{
  const got=[];const gate=createCardGate({reporter:{card:v=>got.push(v)},isProtected:()=>true});
  gate.set(CARD);assert.equal(got.at(-1),null);
});
