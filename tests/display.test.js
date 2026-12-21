import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeDisplay,DISPLAY_SCHEMA,DisplayError} from '../apps/display-schema.js';
import {createDisplayQueue} from '../apps/display-state.js';
import {createDisplaySurface} from '../apps/display.js';
import {createAppShell} from '../apps/shell.js';

const message=(type='text',content={body:'Sample text',format:'plain'},extra={})=>
  ({schema:1,id:'sample',type,title:'Sample content',content,...extra});
const list=()=>message('list',{items:[{title:'Sample headline',subtitle:'Sample summary',source:'Sample publisher',
                                    link:'https://example.invalid/sample'}]});

test('one exported schema generates the API artifact; all supported types normalize',()=>{
  assert.deepEqual(JSON.parse(fs.readFileSync(new URL('../schemas/display-v1.json',import.meta.url))),DISPLAY_SCHEMA);
  for(const [type,content] of [
    ['text',{body:'Sample **text**',format:'markdown'}],['list',{items:[]}],
    ['image',{asset_id:'admitted-image'}],['gallery',{images:[{asset_id:'admitted-image'}]}],
    ['table',{columns:['Name'],rows:[['Sample']]}],['media',{asset_id:'registered-video'}],
    ['audio',{sound_id:'registered-chime'}],['audio',{asset_id:'registered-audio'}],
    ['notify',{text:'Sample notice',level:'info'}],
  ]){
    const value=normalizeDisplay(message(type,content));
    assert.equal(value.type,type);assert.equal(value.ttl_s,120);assert.equal(value.replace,false);
    assert.ok(Object.isFrozen(value.content));
  }
});

test('unknown versions, fields, URLs as assets and active content refuse',()=>{
  for(const value of [message('html',{}),message('text',{body:'x',html:'<b>x</b>'}),
    message('image',{url:'https://example.invalid/a.jpg'}),message('media',{url:'https://example.invalid/v.mp4'}),
    message('text',{body:'x'},{schema:2}),message('text',{body:'x'},{style:'color:red'}),
    message('text',{body:'x'},{ttl_s:0}),message('text',{body:'x'},{ttl_s:true}),
    message('media',{asset_id:'registered-video',loop:true})])assert.throws(()=>normalizeDisplay(value),DisplayError);
});

test('byte, nesting, row, column, image and item bounds are real',()=>{
  for(const value of [message('text',{body:'界'.repeat(3000)}),
    message('list',{items:Array.from({length:21},()=>({title:'x'}))}),
    message('table',{columns:['A','B'],rows:[['only one cell']]}),
    message('table',{columns:Array(7).fill('A'),rows:[]}),
    message('gallery',{images:Array.from({length:9},()=>({asset_id:'a'}))}),
    message('image',{asset_id:'../../state.json'}),message('audio',{sound_id:'a',asset_id:'b'}),
    message('text',{body:'\ud800'}),message('text',{body:'\u0000'})])assert.throws(()=>normalizeDisplay(value),DisplayError);
});

test('links are bounded HTTPS QR data, never a navigation or resource URL',()=>{
  assert.equal(normalizeDisplay(list()).content.items[0].link,'https://example.invalid/sample');
  for(const link of ['javascript:alert(1)','data:text/html,x','file:///etc/passwd','https://user:pw@example.invalid/x']){
    const value=list();value.content.items[0].link=link;
    assert.throws(()=>normalizeDisplay(value),DisplayError);
  }
});

test('publisher namespace, replace and expiry never let one agent overwrite another',()=>{
  let now=0;const q=createDisplayQueue({clock:()=>now});
  q.show('agent-a',message());q.show('agent-b',message());
  assert.equal(q.snapshot().length,2);assert.throws(()=>q.show('agent-a',message()),/exists/);
  q.show('agent-a',message('text',{body:'Sample changed'},{replace:true,ttl_s:5}));
  assert.equal(q.snapshot().find(x=>x.publisher==='agent-a').message.content.body,'Sample changed');
  assert.equal(q.clear('agent-b','not-owned'),false);
  now=5001;assert.equal(q.snapshot().length,1);assert.equal(q.snapshot()[0].publisher,'agent-b');
});

test('duplicate accepted revision cannot renew TTL; stale feed revisions refuse',()=>{
  let now=0;const q=createDisplayQueue({clock:()=>now});const value=message('text',{body:'Sample'},{ttl_s:5});
  q.apply({schema:1,generation:'service-a',seq:1,entries:[{publisher:'agent-a',revision:1,remaining_ms:5000,message:value}]});
  now=4000;q.apply({schema:1,generation:'service-a',seq:1,entries:[{publisher:'agent-a',revision:1,remaining_ms:5000,message:value}]});
  now=5001;assert.equal(q.snapshot().length,0);
  assert.throws(()=>q.apply({schema:1,generation:'service-a',seq:0,entries:[]}),/stale/);
});

test('expired or owner-dismissed revision cannot reappear on an unrelated feed update',()=>{
  let now=0;const q=createDisplayQueue({clock:()=>now}),value=message('text',{body:'Sample'},{ttl_s:5});
  const frame=seq=>({schema:1,generation:'service-a',seq,entries:[{publisher:'agent-a',revision:1,remaining_ms:5000,message:value}]});
  q.apply(frame(1));now=5001;assert.equal(q.snapshot().length,0);q.apply(frame(2));assert.equal(q.snapshot().length,0);
  const newer=frame(3);newer.entries[0].revision=2;q.apply(newer);q.dismiss('agent-a','sample');
  newer.seq=4;q.apply(newer);assert.equal(q.snapshot().length,0);
});

test('retired service generations and invalid partial frames cannot replace live state',()=>{
  const q=createDisplayQueue();
  const frame=(generation,seq)=>({schema:1,generation,seq,entries:[{publisher:'agent-a',revision:1,remaining_ms:5000,message:message()}]});
  q.apply(frame('old',1));q.apply(frame('new',1));assert.throws(()=>q.apply(frame('old',2)),/retired/);
  const partial=frame('new',2);partial.entries.push({publisher:'bad',revision:2,remaining_ms:5000,message:{schema:99}});
  assert.throws(()=>q.apply(partial),DisplayError);assert.equal(q.snapshot().length,1);
  assert.throws(()=>q.apply({...frame('new',2),schema:2}),DisplayError);
});

test('owner dismissal always works even if agent asks for nondismissible content',()=>{
  const q=createDisplayQueue();q.show('agent-a',message('text',{body:'Sample'},{dismissible:false}));
  q.dismiss('agent-a','sample');assert.deepEqual(q.snapshot(),[]);
});

test('queue quota and priority remain bounded and preserve explicit owner exit',()=>{
  const q=createDisplayQueue();for(let i=0;i<8;i++)q.show('agent-a',message('text',{body:'Sample'},{id:'id-'+i}));
  assert.throws(()=>q.show('agent-a',message()),/limit/);
  q.show('agent-b',message('notify',{text:'Sample',level:'warning'},{priority:'attention'}));
  assert.equal(q.snapshot()[0].publisher,'agent-b');q.clearAll();assert.equal(q.snapshot().length,0);
});

class Node {
  constructor(tag){this.tag=tag;this.children=[];this.attributes={};this.listeners={};this._text='';this.hidden=false;
    this.style={setProperty(){}};this.classList={toggle(){},add(){},remove(){}};}
  set innerHTML(_){throw Error('HTML parsing forbidden');}
  set textContent(value){this._text=String(value);this.children=[];}
  get textContent(){return this._text+this.children.map(n=>n.textContent??String(n)).join('');}
  append(...nodes){for(const n of nodes)this.children.push(typeof n==='string'?new Text(n):n);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  setAttribute(k,v){this.attributes[k]=String(v);}
  getAttribute(k){return this.attributes[k]??null;}
  addEventListener(k,fn){this.listeners[k]=fn;}
  remove(){this.removed=true;}
}
class Text {constructor(text){this.textContent=text;this.tag='#text';this.children=[];}}
const document={createElement:tag=>new Node(tag),createTextNode:text=>new Text(text),
                createElementNS:(_ns,tag)=>new Node(tag)};
const nodes=root=>[root,...root.children.flatMap(nodes)];
function surface(options={}){
  const root=new Node('section');globalThis.document=document;
  const display=createDisplaySurface({host:root,...options});return {root,display};
}

test('news list uses the component shell; agent links only create local QR, no anchors',()=>{
  const {root,display}=surface();display.show('sample-agent',list());
  assert.match(root.textContent,/Sample headline/);assert.ok(nodes(root).some(n=>n.attributes?.['data-publisher']==='sample-agent'));
  assert.equal(nodes(root).filter(n=>n.tag==='a').length,0);
  assert.ok(nodes(root).some(n=>n.tag==='svg'&&n.attributes['aria-label']?.includes('QR')));
  assert.match(root.textContent,/example.invalid/);
});

test('HTML, Markdown styles and external image syntax are never interpreted',()=>{
  const {root,display}=surface();
  display.show('sample-agent',message('text',{body:'<script>x</script> **bold** [x]{pulse #f00} ![](https://evil/x.png)',format:'markdown'},{placement:'stage'}));
  assert.match(root.textContent,/<script>x<\/script>/);assert.match(root.textContent,/pulse #f00/);
  assert.ok(nodes(root).some(n=>n.tag==='strong'));
  assert.ok(nodes(root).every(n=>!['script','iframe','video','audio','img','a'].includes(n.tag)));
});

test('assets load only from the fixed local path when admission bridge is available',()=>{
  const {root,display}=surface({capabilities:{imageAssets:true}});
  display.show('sample-agent',message('image',{asset_id:'admitted-image',caption:'Sample picture'}));
  const image=nodes(root).find(n=>n.tag==='img');assert.equal(image.attributes.src,'/api/display/assets/admitted-image');
  assert.match(root.textContent,/Sample picture/);
});

test('missing native capabilities do not create DOM playback or claim it played',()=>{
  const effects=[];const {root,display}=surface({emit:(...args)=>effects.push(args)});
  for(const [type,content]of [['media',{asset_id:'registered-video'}],['audio',{sound_id:'registered-chime'}]]){
    display.show('sample-agent',message(type,content,{replace:true}));
    assert.match(root.textContent,/unavailable/i);assert.ok(nodes(root).every(n=>!['video','audio'].includes(n.tag)));
  }
  assert.deepEqual(effects,[]);
});

test('native play is explicit and late replies cannot update a replacement message',async()=>{
  let finish;const pending=new Promise(resolve=>{finish=resolve;});const effects=[];
  const {root,display}=surface({capabilities:{localVideo:true},emit:(...args)=>{effects.push(args);return pending;}});
  display.show('sample-agent',message('media',{asset_id:'registered-video'}));assert.deepEqual(effects,[]);
  const play=nodes(root).find(n=>n.tag==='button'&&n.textContent==='Play video');const task=play.listeners.click();
  assert.equal(effects[0][0],'media.play');
  display.show('sample-agent',message('text',{body:'Sample replacement'},{replace:true,placement:'stage'}));finish({ok:true});await task;
  assert.doesNotMatch(root.textContent,/accepted/);assert.match(root.textContent,/Sample replacement/);
});

test('same-content ticks preserve controls and owner close; expiry restores idle',()=>{
  let now=0;const {root,display}=surface({clock:()=>now});
  display.show('sample-agent',message('text',{body:'Sample'},{ttl_s:5}));
  const before=nodes(root).find(n=>n.tag==='button'&&n.textContent==='Close');
  now=1000;display.tick();assert.equal(nodes(root).find(n=>n.tag==='button'&&n.textContent==='Close'),before);
  before.listeners.click();assert.equal(root.hidden,true);
  display.show('sample-agent',message('text',{body:'Sample'},{ttl_s:5}));now=6001;display.tick();assert.equal(root.hidden,true);
});

test('lists and tables paginate rather than shrinking type or clipping all rows',()=>{
  const {root,display}=surface();const value=list();value.content.items=Array.from({length:20},(_,i)=>({title:'Sample headline '+i}));
  display.show('sample-agent',value);assert.match(root.textContent,/Sample headline 0/);assert.doesNotMatch(root.textContent,/Sample headline 19/);
  display.next();assert.doesNotMatch(root.textContent,/Sample headline 0\b/);
  display.show('sample-agent',message('table',{columns:['Name'],rows:Array.from({length:20},(_,i)=>['Sample row '+i])},{replace:true}));
  assert.match(root.textContent,/Sample row 0/);assert.doesNotMatch(root.textContent,/Sample row 19/);
});

test('navigation reaches another publisher after the final page',()=>{
  const host=document.createElement('main');const view=createDisplaySurface({host});
  view.show('one',message('text',{body:'One'}));
  view.show('two',message('text',{body:'Two'}));
  assert.match(host.textContent,/Two/);
  view.next();assert.match(host.textContent,/One/);
  view.next(-1);assert.match(host.textContent,/Two/);
});


test('shell attachment respects sleep, quiet hours and teardown',()=>{
  globalThis.document=document;const host=document.createElement('main');
  const shell=createAppShell({now:()=>new Date('2026-12-21T12:00:00Z').getTime()});
  shell.updateSettings({gesture:false});
  const view=shell.attachDisplay({host});view.show('sample-agent',message());
  assert.equal(host.hidden,false);
  shell.store.set({awake:false});assert.equal(host.hidden,true);
  shell.store.set({awake:true,quiet:true});assert.equal(host.hidden,true);
  shell.store.set({quiet:false});assert.equal(host.hidden,false);
  shell.dispose();assert.equal(host.hidden,true);assert.equal(host.children.length,0);
  assert.throws(()=>shell.attachDisplay({host}),/disposed/);
});

test('approved stage size hints are typed; default size follows the reading load',()=>{
  assert.equal(normalizeDisplay(message()).size,'glance');
  assert.equal(normalizeDisplay(message('text',{body:'x'.repeat(700)})).size,'read');
  assert.equal(normalizeDisplay(message('text',{body:'short'},{size:'read'})).size,'read');
  assert.throws(()=>normalizeDisplay(message('text',{body:'short'},{size:'giant'})),DisplayError);
});

test('same-origin bridge publishes data and pins dismissal to the observed revision',async()=>{
  const {createDisplayBridge}=await import('../apps/display-bridge.js');
  const requests=[];let frame={schema:1,generation:'service',seq:1,entries:[{publisher:'agent',revision:3,remaining_ms:5000,message:message('text',{body:'Sample'},{ttl_s:5})}]};
  const got=[];const bridge=createDisplayBridge({surface:{apply:value=>got.push(value)},fetchImpl:async(path,options)=>{
    requests.push([path,options]);return {ok:true,text:async()=>JSON.stringify({display:frame,settings:{units:'C'},revision:1})};
  }});
  bridge.start();await new Promise(resolve=>setTimeout(resolve,10));await bridge.dismiss('agent','sample');bridge.stop();
  assert.equal(got.length,1);assert.equal(requests[0][0],'/api/display');
  assert.equal(requests[1][0],'/api/display/dismiss');assert.deepEqual(JSON.parse(requests[1][1].body),{publisher:'agent',id:'sample',revision:3});
  assert.equal(requests[0][1].credentials,'omit');
});

test('table priorities are typed and preserve original row association',()=>{
  const raw=message('table',{columns:[{label:'Detail',priority:5},{label:'Important',priority:0},'Legacy'],rows:[['detail','important','legacy']]});
  const value=normalizeDisplay(raw);assert.deepEqual(value.content.columns,[{label:'Detail',priority:5},{label:'Important',priority:0},{label:'Legacy',priority:2}]);
  for(const priority of [-1,6,true,'high'])assert.throws(()=>normalizeDisplay(message('table',{columns:[{label:'x',priority}],rows:[]})),DisplayError);
  const {root,display}=surface();display.show('agent',raw);assert.ok(root.textContent.indexOf('Important')<root.textContent.indexOf('Detail'));
});

test('only the four approved text scales change pagination and never shrink the token',()=>{
  const {root,display}=surface();display.show('agent',message('text',{body:'long '.repeat(1000)}));
  for(const scale of [.85,1,1.25,1.5]){display.setTextScale(scale);assert.equal(root.attributes['data-text-scale'],String(scale));}
  assert.throws(()=>display.setTextScale(.5),TypeError);
});

test('placement defaults preserve ambient content and reject arbitrary layout data',()=>{
  for(const type of ['text','list','table','image','gallery','audio']){
    const content={text:{body:'Sample'},list:{items:[]},table:{columns:['A'],rows:[]},image:{asset_id:'a'},gallery:{images:[{asset_id:'a'}]},audio:{sound_id:'a'}}[type];
    assert.equal(normalizeDisplay(message(type,content)).placement,'card');
  }
  assert.equal(normalizeDisplay(message('notify',{text:'Sample'})).placement,'toast');
  assert.equal(normalizeDisplay(message('media',{asset_id:'a'})).placement,'stage');
  for(const placement of ['toast','card','half','stage'])assert.equal(normalizeDisplay(message('text',{body:'Sample'},{placement})).placement,placement);
  for(const placement of ['fullscreen',{x:0},true])assert.throws(()=>normalizeDisplay(message('text',{body:'x'},{placement})),DisplayError);
});

test('several default cards stack, and the oldest is evicted when the budget fills',()=>{
  const dropped=[];const {root,display}=surface({onDismiss:(publisher,id)=>dropped.push([publisher,id])});
  display.show('agent',message('text',{body:'First'},{id:'first'}));
  display.show('agent',message('text',{body:'Second'},{id:'second'}));
  assert.match(root.textContent,/First/);assert.match(root.textContent,/Second/);
  assert.equal(root.attributes['data-mode'],'ambient');
  for(let i=0;i<6;i++)display.show('agent',message('text',{body:'Later '+i},{id:'later-'+i}));
  assert.ok(dropped.some(([,id])=>id==='first'));assert.doesNotMatch(root.textContent,/First/);
  assert.ok(display.queue.snapshot().length>=2);
});

test('stage takeover is explicit and closing it reveals the ambient cards again',()=>{
  const {root,display}=surface();display.show('agent',message('text',{body:'Ambient'},{id:'ambient'}));
  display.show('agent',message('text',{body:'Explicit stage'},{id:'stage',placement:'stage'}));
  assert.equal(root.attributes['data-mode'],'stage');
  display.clear('agent','stage');assert.equal(root.attributes['data-mode'],'ambient');assert.match(root.textContent,/Ambient/);
});

test('overflow dismissal during feed application is bound to that arriving frame',async()=>{
  const {createDisplayBridge}=await import('../apps/display-bridge.js');let bridge;const writes=[];
  const frame={schema:1,generation:'service',seq:1,entries:[{publisher:'agent',revision:7,remaining_ms:5000,message:message('text',{body:'x'},{ttl_s:5})}]};
  bridge=createDisplayBridge({surface:{apply(){bridge.dismiss('agent','sample');}},fetchImpl:async(path,options)=>{
    if(options.method==='POST')writes.push(JSON.parse(options.body));return {ok:true,text:async()=>JSON.stringify({display:frame,settings:{}})};
  }});
  bridge.start();await new Promise(resolve=>setTimeout(resolve,10));bridge.stop();
  assert.deepEqual(writes,[{publisher:'agent',id:'sample',revision:7}]);
});
