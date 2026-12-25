import test from 'node:test';
import assert from 'node:assert/strict';
import {createDisplayQueue} from '../apps/display-state.js';
const msg=(id,placement='card')=>({schema:1,id,type:'text',placement,content:{body:id}});
test('regions newest foreground retires previous across publishers and clear never resurrects',()=>{
 const q=createDisplayQueue();q.show('a',msg('old'));q.show('b',msg('new','stage'));
 assert.deepEqual(q.snapshot().map(r=>r.message.id),['new']);q.clear('b','new');assert.deepEqual(q.snapshot(),[]);
 q.show('a',msg('alias','half'));assert.equal(q.snapshot()[0].message.placement,'card');
});
test('regions toasts have an independent three-message bound',()=>{
 const q=createDisplayQueue();q.show('a',msg('main'));
 for(let i=0;i<4;i++)q.show('b',msg('toast'+i,'toast'));
 assert.deepEqual(q.snapshot().map(r=>r.message.id),['main','toast1','toast2','toast3']);
});

test('a retired revision in a later frame cannot retire the current foreground',()=>{
 const q=createDisplayQueue(),row=(publisher,id)=>({publisher,revision:1,remaining_ms:100000,message:msg(id)});
 const apply=(seq,entries)=>q.apply({schema:1,generation:'synthetic',seq,entries});
 apply(1,[row('a','one')]);apply(2,[row('b','two')]);
 apply(3,[row('b','two'),row('a','one')]);
 assert.deepEqual(q.snapshot().map(r=>r.message.id),['two']);
});
