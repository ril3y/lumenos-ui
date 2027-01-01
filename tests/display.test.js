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

test('publisher IDs and replacement remain separate while newest foreground retires older content',()=>{
  let now=0;const q=createDisplayQueue({clock:()=>now});
  q.show('agent-a',message());assert.throws(()=>q.show('agent-a',message()),/exists/);q.show('agent-b',message());
  assert.equal(q.snapshot().length,1);
  q.show('agent-a',message('text',{body:'Sample changed'},{replace:true,ttl_s:5}));
  assert.equal(q.snapshot().find(x=>x.publisher==='agent-a').message.content.body,'Sample changed');
  assert.equal(q.clear('agent-b','not-owned'),false);
  now=5001;assert.equal(q.snapshot().length,0);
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
  q.show('agent-a',message());assert.equal(q.snapshot().length,1);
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

test('navigation cannot reveal a retired publisher after the final page',()=>{
  const host=document.createElement('main');const view=createDisplaySurface({host});
  view.show('one',message('text',{body:'One'}));
  view.show('two',message('text',{body:'Two'}));
  assert.match(host.textContent,/Two/);
  view.next();assert.doesNotMatch(host.textContent,/One/);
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
  assert.equal(got.length,1);assert.equal(requests[0][0],'/api/display?schema=2');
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
  for(const placement of ['toast','card','half','stage'])assert.equal(normalizeDisplay(message('text',{body:'Sample'},{placement})).placement,placement==='half'?'card':placement);
  for(const placement of ['fullscreen',{x:0},true])assert.throws(()=>normalizeDisplay(message('text',{body:'x'},{placement})),DisplayError);
});

test('one foreground remains after any number of new cards',()=>{
  const {root,display}=surface();
  display.show('agent',message('text',{body:'First'},{id:'first'}));
  display.show('agent',message('text',{body:'Second'},{id:'second'}));
  assert.doesNotMatch(root.textContent,/First/);assert.match(root.textContent,/Second/);
  assert.equal(display.queue.snapshot().length,1);
});
test('closing a stage leaves Main empty without resurrecting ambient content',()=>{
  const {root,display}=surface();display.show('agent',message('text',{body:'Ambient'},{id:'ambient'}));
  display.show('agent',message('text',{body:'Explicit stage'},{id:'stage',placement:'stage'}));
  assert.equal(root.attributes['data-mode'],'stage');
  display.clear('agent','stage');assert.equal(root.hidden,true);assert.doesNotMatch(root.textContent,/Ambient/);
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

/* Face slot lanes (spec 6.4): rects in canvas px replace the physical split. */
function laned(lanes,options={}){
  globalThis.document=document;const root=new Node('section'),vars={},geometry=[];root.style={setProperty(k,v){vars[k]=v;}};
  const display=createDisplaySurface({host:root,lanes,onGeometry:g=>geometry.push(g),...options});return {root,display,vars,geometry};
}
const DEFAULT_LANES={main:{x:60,y:440,w:960,h:1000},toast:{x:470,y:460,w:550,h:240},max:3};
const toast=id=>message('notify',{text:'Sample '+id,level:'info'},{id,placement:'toast'});
test('default lanes reproduce the regions-v2 numbers on the 1080x1920 panel',()=>{
  const legacy=laned(null),face=laned(DEFAULT_LANES);
  for(const s of [legacy,face]){s.display.show('agent',message('text',{body:'Main'},{id:'main'}));s.display.show('agent',toast('t1'));s.display.show('agent',toast('t2'));}
  for(const key of ['--lane-left','--lane-width','--lane-top','--lane-height','--toast-top','--toast-height','--toast-left','--toast-width'])
    assert.equal(face.vars[key],legacy.vars[key],key);
  assert.deepEqual([face.vars['--lane-top'],face.vars['--lane-height'],face.vars['--toast-left'],face.vars['--toast-top']],['724px','716px','470px','460px']);
  assert.deepEqual(face.geometry.at(-1),{mode:'ambient',foreground:true,toasts:2,main:{x:60,y:724,w:960,h:716}});
  face.display.clear('agent','t1');face.display.clear('agent','t2');assert.equal(face.vars['--lane-top'],'440px');assert.equal(face.vars['--lane-height'],'1000px');
  const stage=laned(DEFAULT_LANES),old=laned(null);
  for(const s of [stage,old]){s.display.show('agent',message('text',{body:'Stage'},{id:'s',placement:'stage'}));s.display.show('agent',toast('t'));}
  for(const key of ['--lane-left','--lane-width','--lane-top','--lane-height'])assert.equal(stage.vars[key],old.vars[key],'stage '+key);
});
test('a moved toast rect: toasts land in it and Main takes the larger side',()=>{
  const below=laned({main:{x:60,y:440,w:960,h:1000},toast:{x:60,y:1196,w:960,h:240},max:3});
  below.display.show('agent',message('text',{body:'Main'},{id:'main'}));
  assert.equal(below.vars['--lane-top'],'440px');assert.equal(below.vars['--lane-height'],'1000px','no toasts: the whole slot');
  below.display.show('agent',toast('t'));
  assert.deepEqual(['--toast-left','--toast-top','--toast-width','--toast-height'].map(k=>below.vars[k]),['60px','1196px','960px','240px']);
  assert.deepEqual([below.vars['--lane-top'],below.vars['--lane-height']],['440px','732px'],'above: 1196-24-440');
  const apart=laned({main:{x:60,y:440,w:960,h:600},toast:{x:60,y:1400,w:960,h:120},max:3});
  apart.display.show('agent',message('text',{body:'Main'},{id:'main'}));apart.display.show('agent',toast('t'));
  assert.deepEqual([apart.vars['--lane-top'],apart.vars['--lane-height']],['440px','600px'],'no intersection: Main unchanged');
});
test('toast capacity follows opts.max; one foreground, newest wins',()=>{
  const one=laned({...DEFAULT_LANES,max:1});
  for(const id of ['t1','t2','t3'])one.display.show('agent',toast(id));
  assert.deepEqual(one.display.queue.snapshot().map(r=>r.message.id),['t3']);
  one.display.show('a',message('text',{body:'A'},{id:'a'}));one.display.show('b',message('text',{body:'B'},{id:'b'}));
  assert.deepEqual(one.display.queue.snapshot().map(r=>r.message.id).sort(),['b','t3']);
  const three=laned(DEFAULT_LANES);for(const id of ['t1','t2','t3','t4'])three.display.show('agent',toast(id));
  assert.deepEqual(three.display.queue.snapshot().map(r=>r.message.id),['t2','t3','t4']);
});
test('lanes scale with the .screen letterbox off the panel',()=>{
  const saved=[globalThis.innerWidth,globalThis.innerHeight];globalThis.innerWidth=1120;globalThis.innerHeight=860;
  try{
    const s=laned(DEFAULT_LANES);s.display.show('agent',message('text',{body:'Main'},{id:'main'}));s.display.show('agent',toast('t'));
    const u=860*.5625/1080,ox=(1120-1080*u)/2;
    assert.equal(s.vars['--toast-left'],(ox+470*u)+'px');assert.equal(s.vars['--toast-top'],(460*u)+'px');
    assert.equal(s.vars['--lane-top'],(724*u)+'px');assert.equal(s.vars['--lane-left'],(ox+60*u)+'px');
    s.display.setLanes({main:{x:100,y:500,w:800,h:900},toast:{x:500,y:1500,w:500,h:200},max:2});
    assert.equal(s.vars['--lane-left'],(ox+100*u)+'px');assert.equal(s.vars['--toast-top'],(1500*u)+'px');
  }finally{[globalThis.innerWidth,globalThis.innerHeight]=saved;}
});
test('a toast rect that leaves no usable side of Main: Main keeps its whole rect and toasts layer above it',()=>{
  const full=laned({main:{x:60,y:440,w:960,h:480},toast:{x:60,y:440,w:960,h:480},max:3});
  full.display.show('agent',message('text',{body:'Main'},{id:'main'}));full.display.show('agent',toast('t'));
  assert.deepEqual([full.vars['--lane-top'],full.vars['--lane-height']],['440px','480px']);
  assert.deepEqual(full.geometry.at(-1).main,{x:60,y:440,w:960,h:480});
  const thin=laned({main:{x:60,y:440,w:960,h:600},toast:{x:60,y:560,w:960,h:400},max:3});   // above 96, below 0: both under the 480 slot minimum
  thin.display.show('agent',message('text',{body:'Main'},{id:'main'}));thin.display.show('agent',toast('t'));
  assert.deepEqual([thin.vars['--lane-top'],thin.vars['--lane-height']],['440px','600px']);
  for(const s of [full,thin])assert.ok(parseFloat(s.vars['--lane-height'])>0);
});
/* code-lulu review face-editor-8ef5229 P2: Main is never cropped below its slot minimum to dodge a toast. */
test('Main never shrinks below the slot minimum or the card minimum: it keeps its rect and the toast layers',()=>{
  for(const scale of [.85,1,1.25,1.5]){
    const s=laned({main:{x:60,y:440,w:960,h:480,z:20,index:0},toast:{x:60,y:704,w:480,h:120,z:0,index:1},max:3});s.display.setTextScale(scale);
    s.display.show('agent',message('text',{body:'Main'},{id:'main'}));s.display.show('agent',toast('t'));
    assert.deepEqual([s.vars['--lane-top'],s.vars['--lane-height']],['440px','480px'],'review repro at '+scale+' (old: 440/240)');
  }
  // a side that keeps 480 canvas px (the catalog agent-main minimum) is still used: the default face keeps today's split
  const roomy=laned({main:{x:60,y:440,w:960,h:1000},toast:{x:60,y:700,w:960,h:120},max:3});
  roomy.display.show('agent',message('text',{body:'Main'},{id:'main'}));roomy.display.show('agent',toast('t'));
  assert.deepEqual([roomy.vars['--lane-top'],roomy.vars['--lane-height']],['844px','596px']);
  // one canvas px short of the minimum on both sides: whole rect
  const tight=laned({main:{x:60,y:440,w:960,h:1000},toast:{x:60,y:943,w:960,h:120},max:3});   // above 479, below 353
  tight.display.show('agent',message('text',{body:'Main'},{id:'main'}));tight.display.show('agent',toast('t'));
  assert.deepEqual([tight.vars['--lane-top'],tight.vars['--lane-height']],['440px','1000px']);
});
test('slot z orders the two lanes (ascending z, ties to array order); no face keeps toasts above',()=>{
  const zOf=s=>[s.root.children[0].style.zIndex,s.root.children[1].style.zIndex];   // [Main lane, toast lane]
  const show=s=>{s.display.show('agent',message('text',{body:'Main'},{id:'main'}));s.display.show('agent',toast('t'));return s;};
  assert.deepEqual(zOf(show(laned({...DEFAULT_LANES,main:{...DEFAULT_LANES.main,z:0,index:0},toast:{...DEFAULT_LANES.toast,z:3,index:5}}))),['1','2'],'default: toasts above');
  assert.deepEqual(zOf(show(laned({main:{x:60,y:440,w:960,h:480,z:20,index:0},toast:{x:60,y:600,w:480,h:120,z:0,index:1},max:3}))),['2','1'],'Main z20 over toast z0');
  assert.deepEqual(zOf(show(laned({main:{x:60,y:440,w:960,h:480,z:5,index:3},toast:{x:60,y:600,w:480,h:120,z:5,index:1},max:3}))),['2','1'],'tie: later in the array paints above');
  assert.deepEqual(zOf(show(laned({main:{x:60,y:440,w:960,h:480,z:5,index:0},toast:{x:60,y:600,w:480,h:120,z:5,index:1},max:3}))),['1','2']);
  assert.deepEqual(zOf(show(laned(null))),['',''],'no face: auto, toast lane after Main in the DOM');
});

/* Face pages (face-pages spec 2, 8.2): a page change moves Main/toast lanes to the new page's slot rects without
   clearing content: the foreground is never retired, toasts keep their lane and TTL, and nothing is dismissed. */
test('page switch: lanes move, foreground and toasts stay with their TTL; newest-foreground retirement unchanged',()=>{
  let now=0;const dismissed=[];
  const s=laned(DEFAULT_LANES,{clock:()=>now,onDismiss:(p,id)=>dismissed.push(id)});
  s.display.show('agent',message('text',{body:'Main'},{id:'main',ttl_s:60}));s.display.show('agent',toast('t1'));s.display.show('agent',toast('t2'));
  const ttl=()=>Object.fromEntries(s.display.queue.snapshot().map(r=>[r.message.id,r.remaining_ms]));
  const before=ttl();now=1000;
  const morning={main:{x:60,y:700,w:960,h:700,z:0,index:0},toast:{x:60,y:1500,w:960,h:240,z:3,index:2},max:3};
  s.display.setLanes(morning);
  assert.deepEqual(Object.keys(ttl()).sort(),['main','t1','t2'],'nothing retired by the page change');
  for(const [id,ms]of Object.entries(ttl()))assert.equal(ms,before[id]-1000,'TTL runs on, not reset: '+id);
  assert.deepEqual(['--toast-left','--toast-top','--lane-top','--lane-height'].map(k=>s.vars[k]),['60px','1500px','700px','700px']);
  assert.deepEqual(dismissed,[]);
  s.display.setLanes(DEFAULT_LANES);now=2000;
  assert.deepEqual(Object.keys(ttl()).sort(),['main','t1','t2'],'and back again');
  s.display.show('other',message('text',{body:'Newer'},{id:'newer'}));
  assert.deepEqual(s.display.queue.snapshot().map(r=>r.message.id).sort(),['newer','t1','t2'],'regions-v2: the newest foreground still retires the previous');
});

/* Coordinator decision (face pages): a page change never dismisses. When the entering page's toast slot holds fewer
   toasts (smaller opts.max or a shorter rect) the overflow is hidden, still queued with its TTL running, and comes
   back when capacity returns or a visible toast goes; only arrivals retire toasts for capacity. */
test('page switch to a smaller toast slot hides overflow toasts (queued, TTL running) and never dismisses',()=>{
  let now=0;const dismissed=[];
  const s=laned(DEFAULT_LANES,{clock:()=>now,onDismiss:(p,id)=>dismissed.push(id)});
  const shown=()=>s.root.children[1].children.length,queued=()=>s.display.queue.snapshot().map(r=>r.message.id);
  for(const id of ['t1','t2','t3'])s.display.show('agent',toast(id));
  assert.equal(shown(),3);const ttl=()=>Object.fromEntries(s.display.queue.snapshot().map(r=>[r.message.id,r.remaining_ms]));const before=ttl();
  now=500;s.display.setLanes({...DEFAULT_LANES,max:1});
  assert.deepEqual(queued(),['t1','t2','t3'],'all still queued');assert.equal(shown(),1,'only one fits');assert.deepEqual(dismissed,[]);
  for(const [id,ms]of Object.entries(ttl()))assert.equal(ms,before[id]-500,'TTL runs on while hidden: '+id);
  s.display.setLanes({...DEFAULT_LANES,toast:{x:470,y:460,w:550,h:120}});
  assert.equal(shown(),1,'a shorter slot: overflow hidden too');assert.deepEqual(queued(),['t1','t2','t3']);assert.deepEqual(dismissed,[]);
  s.display.setLanes(DEFAULT_LANES);assert.equal(shown(),3,'capacity returns: hidden toasts come back');
  s.display.setLanes({...DEFAULT_LANES,max:1});assert.equal(shown(),1);
  s.display.clear('agent','t3');assert.equal(shown(),1,'the visible one went: a hidden one is revealed');assert.deepEqual(queued(),['t1','t2']);
  s.display.show('agent',toast('t4'));
  assert.deepEqual(dismissed,['t1'],'an arrival still retires the oldest for capacity, one per arrival');
  assert.deepEqual(queued(),['t2','t4']);assert.equal(shown(),1);
});

test('media-v1: image availability follows control live, galleries need both flags, caption stands in otherwise',()=>{
  const {root,display}=surface();
  display.show('sample-agent',message('image',{asset_id:'m_'+'1'.repeat(32),caption:'Harbor at dawn'}));
  assert.ok(nodes(root).every(n=>n.tag!=='img'));assert.match(root.textContent,/Harbor at dawn/);
  display.setCapabilities({imageAssets:true,galleryAssets:false});
  assert.equal(nodes(root).find(n=>n.tag==='img').attributes.src,'/api/display/assets/m_'+'1'.repeat(32));
  display.setCapabilities({imageAssets:false,galleryAssets:false});                    // a failed poll turns it off
  assert.ok(nodes(root).every(n=>n.tag!=='img'));
  display.setCapabilities({imageAssets:true,galleryAssets:false});
  display.show('sample-agent',message('gallery',{images:[{asset_id:'m_'+'2'.repeat(32),caption:'One'},{asset_id:'m_'+'3'.repeat(32)}]},{replace:true}));
  assert.ok(nodes(root).every(n=>n.tag!=='img'));                                         // no gallery support yet
  display.setCapabilities({imageAssets:true,galleryAssets:true});
  assert.equal(nodes(root).filter(n=>n.tag==='img').length,1);
});

test('display markdown keeps one level of structure: heading levels, numbered lists, quotes',async()=>{
  globalThis.document=document;
  const {renderDisplayMarkdown}=await import('../apps/markdown.js');
  const out=renderDisplayMarkdown('# Big\n## Mid\n### Small\nPlain\n- a\n- b\n3. three\n4. four\n> one\n> two\n\n<b>x</b>');
  assert.deepEqual(out.map(n=>n.tag),['h3','h3','h3','p','ul','ol','blockquote','p']);
  assert.deepEqual(out.slice(0,3).map(n=>n.className),['md-h1','md-h2','md-h3']);
  assert.equal(out[4].children.length,2);
  assert.equal(out[5].attributes.start,'3','a list that starts at 3 keeps its number');
  assert.equal(out[6].textContent,'one two','consecutive quote lines join');
  assert.equal(out[7].textContent,'<b>x</b>','HTML stays literal text');
  const nested=renderDisplayMarkdown('- a\n  - b\n> > c');
  assert.ok(nested.every(n=>!n.children.some(c=>['ul','ol','blockquote'].includes(c.tag))),'no nesting');
  const one=renderDisplayMarkdown('1. a\n- b');
  assert.deepEqual(one.map(n=>n.tag),['ol','ul'],'switching marker starts a new list');
  assert.equal(one[0].attributes.start,undefined);
});

test('table columns are sized by content, fit as many as the width allows, repeat the key column',async()=>{
  const {tableColumns}=await import('../apps/display-card.js');
  const data={columns:[{label:'Symbol',priority:0},{label:'Price',priority:0},{label:'Change',priority:0},{label:'Volume',priority:0}].map(c=>c),
    rows:[['ACME','$182.40','▲ +1.8%','1.2M']]};
  const wide=tableColumns(data,960,48);
  assert.equal(wide.length,1,'four short columns share one page on the Mirror lane');
  assert.ok(Math.abs(wide[0].reduce((s,c)=>s+c.share,0)-100)<0.5);
  assert.ok(wide[0][1].share>wide[0][0].share,'a longer column gets more width');
  const narrow=tableColumns(data,420,48);
  assert.ok(narrow.length>1);
  for(const page of narrow.slice(1))assert.equal(page[0].index,0,'later pages lead with the key column');
  const ordered=tableColumns({columns:[{label:'Detail',priority:5},{label:'Name',priority:0}],rows:[['d','n']]},960,48);
  assert.deepEqual(ordered[0].map(c=>c.index),[1,0],'priority order, original cell association kept');
  assert.deepEqual(tableColumns(data,960,48,true).map(p=>p.length),[1,1,1,1],'short screens show one column a page');
  const long={columns:[{label:'Note',priority:0},{label:'Who',priority:0}],rows:[['W'.repeat(256),'Al']]};
  assert.ok(tableColumns(long,960,48)[0][0].want<=960*.6+0.01,'one long cell is capped and wraps');
});

test('a notification in the toast lane keeps its title and source, without echoing the title',()=>{
  const {root,display}=surface();
  display.show('sample-agent',message('notify',{text:'Door open for 20 minutes',level:'warning'},{id:'n1',title:'Garage',source:'Home sensors',placement:'toast'}));
  const notice=nodes(root).find(n=>n.className==='display-notice-text');
  assert.equal(notice.textContent,'Garage Door open for 20 minutes · Home sensors');
  display.show('sample-agent',message('notify',{text:'Tea is ready — remove the leaves',level:'info'},{id:'n2',title:'Tea is ready',placement:'toast'}));
  const texts=nodes(root).filter(n=>n.className==='display-notice-text').map(n=>n.textContent);
  assert.ok(texts.includes('Tea is ready — remove the leaves'));
  display.show('sample-agent',message('notify',{text:'Carbon monoxide detected',level:'warning'},{id:'n3',title:'Car',placement:'toast'}));
  assert.ok(nodes(root).filter(n=>n.className==='display-notice-text').map(n=>n.textContent).includes('Car Carbon monoxide detected'),
    'a title that is only a word prefix is kept');
});

test('notice title echo needs a whole-phrase match',async()=>{
  const {echoes}=await import('../apps/display-card.js');
  assert.equal(echoes('Tea is ready — remove the leaves','Tea is ready'),true);
  assert.equal(echoes('Tea is ready','tea is ready'),true);
  assert.equal(echoes('Tea is ready: now','Tea is ready'),true);
  assert.equal(echoes('Carbon monoxide detected','Car'),false);
  assert.equal(echoes('Garage2 open','Garage'),false);
  assert.equal(echoes('Ölstand niedrig','Öl'),false);
  assert.equal(echoes('Car\u{1D483}on monoxide','Car'),false,'astral letter after the prefix');
  assert.equal(echoes('Cafe\u0301 open','Cafe'),false,'combining mark after the prefix');
  assert.equal(echoes('anything',''),true);
});

test('the surface reports the foreground card it placed, with revision and frame generation',()=>{
  globalThis.document=document;const host=document.createElement('main'),cards=[];
  const surface=createDisplaySurface({host,onCard:c=>cards.push(c)});
  const gen='0123456789abcdef0123456789abcdef',card=message('text',{body:'Creak',format:'plain'},{id:'playing'});
  surface.apply({schema:1,generation:gen,seq:1,entries:[{publisher:'app_boo',revision:2,remaining_ms:5000,message:card}]});
  assert.deepEqual(cards.at(-1),{publisher:'app_boo',id:'playing',revision:2,generation:gen});
  surface.setVisible(false);assert.equal(cards.at(-1),null,'asleep or quiet: nothing is on glass');
  surface.setVisible(true);assert.equal(cards.at(-1).revision,2);
  const n=cards.length;surface.tick();assert.equal(cards.length,n,'reported only on change');
  surface.apply({schema:1,generation:gen,seq:2,entries:[]});assert.equal(cards.at(-1),null);
  surface.show('local',message());assert.equal(cards.at(-1),null,'a local card has no control revision to confirm');
});

test('only an exact picture-only stage suppresses its text and still occupies the stage',()=>{
  const generation='0123456789abcdef0123456789abcdef';
  const stage={publisher:'app_boo',id:'playing',revision:2,seconds:5,without_card:true};
  const card=message('text',{body:'Playing label',format:'plain'},{id:'playing',placement:'stage',ttl_s:5});
  const entry={publisher:'app_boo',revision:2,remaining_ms:5000,message:card};
  const frame={schema:1,generation,seq:1,entries:[entry]};
  for(const patch of [{revision:3},{publisher:'app_other'},{id:'other'},{without_card:1},{without_card:false}]){
    const reports=[],{display,root}=surface({onCard:v=>reports.push(v)});
    display.apply(frame,{stage:{...stage,...patch}});
    assert.equal(root.hidden,false,JSON.stringify(patch));
    assert.match(root.textContent,/Playing label/);
    assert.deepEqual(reports.at(-1),{publisher:'app_boo',id:'playing',revision:2,generation});
    display.dispose();
  }
  const reports=[],{display,root}=surface({onCard:v=>reports.push(v)});
  const html=new Node('html');root.ownerDocument={documentElement:html};
  display.apply(frame,{stage});
  assert.equal(html.attributes['data-display-mode'],'stage');
  assert.equal(html.attributes['data-display-foreground'],'true');
  assert.equal(root.hidden,true);
  assert.doesNotMatch(root.textContent,/Playing label/);
  assert.deepEqual(reports.at(-1),{publisher:'app_boo',id:'playing',revision:2,generation,pictureOnly:true});
  display.setVisible(false);assert.equal(reports.at(-1),null);
  display.setVisible(true);assert.equal(reports.at(-1).pictureOnly,true);
  display.apply({...frame,seq:2,entries:[]});
  assert.equal(html.attributes['data-display-mode'],'ambient');
  assert.equal(reports.at(-1),null);
  display.dispose();
});
