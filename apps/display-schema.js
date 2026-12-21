/* Display v1: executable contract + exportable JSON Schema from the same data.
 * No network, DOM, media playback, authorization or operator-config side effects.
 * JSON Schema consumers must also enforce x-utf8-bytes, text/control and QR checks.
 */
export class DisplayError extends Error {}
const fail = (ok, code) => { if (!ok) throw new DisplayError(code); };
const string = (bytes, extra={}) => ({type:'string',maxLength:bytes,'x-utf8-bytes':bytes,'x-text':true,...extra});
const object = (properties,required=[]) => ({type:'object',additionalProperties:false,properties,required});
const array = (items,maxItems,minItems=0) => ({type:'array',items,maxItems,minItems});
const id = string(64,{minLength:1,pattern:'^[A-Za-z0-9_-]+$'});
const image = object({asset_id:id,caption:string(240,{default:''})},['asset_id']);
const fit = {enum:['contain','cover'],default:'contain'};
const column={oneOf:[string(80,{minLength:1}),object({label:string(80,{minLength:1}),priority:{type:'integer',minimum:0,maximum:5}},['label','priority'])]};
const CONTENT = {
  text:object({body:string(8192,{minLength:1,'x-multiline':true}),format:{enum:['plain','markdown'],default:'plain'}},['body']),
  list:object({items:array(object({title:string(160,{minLength:1}),subtitle:string(512,{default:''}),
    source:string(80,{default:''}),time:string(48,{default:''}),thumb_asset_id:id,
    link:string(1024,{pattern:'^https://','x-qr-https':true})},['title']),20)},['items']),
  image:object({...image.properties,fit},['asset_id']),
  gallery:object({images:array(image,8,1),fit},['images']),
  table:object({columns:array(column,6,1),rows:array(array(string(256),6,1),20)},['columns','rows']),
  media:object({asset_id:id,loop:{const:false,default:false}},['asset_id']),
  audio:{oneOf:[object({sound_id:id},['sound_id']),object({asset_id:id},['asset_id'])]},
  notify:object({text:string(512,{minLength:1}),level:{enum:['info','warning'],default:'info'}},['text']),
};
const COMMON=object({schema:{const:1},id,type:{enum:Object.keys(CONTENT)},title:string(120,{default:''}),
  source:string(80,{default:''}),priority:{enum:['normal','attention'],default:'normal'},
  ttl_s:{type:'integer',minimum:5,maximum:3600,default:120},replace:{type:'boolean',default:false},
  dismissible:{type:'boolean',default:true},size:{enum:['glance','read']},placement:{enum:['toast','card','half','stage'],description:'Regions-v2: one newest foreground; half is a deprecated alias for card; toasts have a separate lane.'},content:{}},['schema','id','type','content']);
export const DISPLAY_SCHEMA = {
  $schema:'https://json-schema.org/draft/2020-12/schema',
  $id:'urn:lumenos:display:1',title:'LumenOS typed display v1',...COMMON,
  oneOf:Object.entries(CONTENT).map(([type,content])=>({properties:{type:{const:type},content}})),
};
const freeze=value=>{
  if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}
  return value;
};
freeze(DISPLAY_SCHEMA);
export function qrURL(value) {
  let url;try{url=new URL(value);}catch{throw new DisplayError('QR link invalid');}
  fail(url.protocol==='https:'&&url.hostname&&!url.username&&!url.password,'QR link must be HTTPS without credentials');
  fail(url.href.length<=1024,'QR link too long after normalization');
  return url.href; // Canonical ASCII representation; never fetched or navigated by the renderer.
}
function validate(schema,value,path) {
  if(schema.oneOf){
    const matches=[];
    for(const branch of schema.oneOf){try{matches.push(validate(branch,value,path));}catch(e){if(!(e instanceof DisplayError))throw e;}}
    fail(matches.length===1,path+': expected exactly one shape');return matches[0];
  }
  if('const'in schema)fail(value===schema.const,path+': constant');
  if(schema.enum)fail(schema.enum.includes(value),path+': unsupported value');
  if(schema.type==='object'){
    fail(value!==null&&typeof value==='object'&&!Array.isArray(value)&&
      [Object.prototype,null].includes(Object.getPrototypeOf(value)),path+': object required');
    fail(Object.keys(value).every(key=>Object.hasOwn(schema.properties,key)),path+': unknown field');
    fail(schema.required.every(key=>Object.hasOwn(value,key)),path+': missing field');
    const out={};
    for(const [key,rule]of Object.entries(schema.properties)){
      if(Object.hasOwn(value,key))out[key]=validate(rule,value[key],path+'.'+key);
      else if('default'in rule)out[key]=structuredClone(rule.default);
    }
    return out;
  }
  if(schema.type==='array'){
    fail(Array.isArray(value)&&value.length>=schema.minItems&&value.length<=schema.maxItems,path+': array bounds');
    return Array.from(value,(item,i)=>validate(schema.items,item,path+'['+i+']'));
  }
  if(schema.type==='string'){
    fail(typeof value==='string',path+': string required');
    fail(Array.from(value).every(c=>{const n=c.codePointAt(0);return !(n>=0xd800&&n<=0xdfff);}),path+': invalid Unicode');
    fail(new TextEncoder().encode(value).length<=schema['x-utf8-bytes']&&value.length>=(schema.minLength??0),path+': UTF8 bounds');
    fail(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)&&
      (schema['x-multiline']||!/[\n\r\t]/u.test(value)),path+': control text');
    if(schema.pattern)fail(new RegExp(schema.pattern).test(value),path+': format');
    if(schema['x-qr-https'])return qrURL(value);
  }
  if(schema.type==='integer')fail(Number.isSafeInteger(value)&&value>=schema.minimum&&value<=schema.maximum,path+': integer bounds');
  if(schema.type==='boolean')fail(typeof value==='boolean',path+': boolean required');
  return value;
}
export function normalizeDisplay(raw) {
  const value=validate(COMMON,raw,'display');
  value.content=validate(CONTENT[value.type],raw.content,'display.content');
  if(!value.placement)value.placement=value.type==='notify'?'toast':value.type==='media'?'stage':'card';
  if(value.placement==='half')value.placement='card';
  if(!value.size)value.size=value.type==='notify'?'read':(value.type==='text'&&Array.from(value.content.body).length>600||value.type==='list'&&value.content.items.length>5)?'read':'glance';
  if(value.type==='table')value.content.columns=value.content.columns.map(c=>typeof c==='string'?{label:c,priority:2}:c);
  if(value.type==='table')fail(value.content.rows.every(row=>row.length===value.content.columns.length),'table row width');
  if(value.type==='text')fail(value.content.body.split('\n').length<=128,'text line limit');
  fail(new TextEncoder().encode(JSON.stringify(value)).length<=32768,'display byte limit');
  return freeze(value);
}
