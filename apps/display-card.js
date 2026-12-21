/* Typed display surface. Only normalized data enters the component tree.
 * No network, browser navigation, autoplay, DOM video/audio or native authority.
 */
import {el,Button,QRLink} from './components.js';
import {renderDisplayMarkdown} from './markdown.js';
import {createDisplayQueue} from './display-state.js';

const chunks=(values,n)=>{const out=[];for(let i=0;i<values.length;i+=n)out.push(values.slice(i,i+n));return out.length?out:[[]];};
const titleFor={text:'Message',list:'List',image:'Image',gallery:'Gallery',table:'Table',media:'Video',audio:'Sound',notify:'Notice'};
export function createDisplayCard({host,clock=()=>performance.now(),capabilities={},emit=()=>({ok:false}),onDismiss=()=>{},bounds=null,onLayout=()=>{}}) {
  const queue=createDisplayQueue({clock});
  const caps=Object.freeze({imageAssets:capabilities.imageAssets===true,localVideo:capabilities.localVideo===true,
                            localAudio:capabilities.localAudio===true});
  let selected=null,page=0,identity='',disposed=false,allowed=true,pages=[],textScale=1;
  const contextClock=el('span'),contextWeather=el('span');
  const context=el('div',{class:'display-context','aria-label':'Mirror context'},[contextClock,contextWeather]);
  const heading=el('h2'),publisher=el('p',{class:'display-publisher'}),source=el('p',{class:'display-source'});
  const body=el('div',{class:'display-body'}),counter=el('span',{class:'display-counter'}),status=el('p',{class:'display-status','aria-live':'polite'});
  const close=Button('Close',()=>{const entry=current();if(entry){queue.dismiss(entry.publisher,entry.message.id);onDismiss(entry.publisher,entry.message.id);}render();});
  const previous=Button('Previous',()=>next(-1)),following=Button('Next',()=>next(1));
  host.classList.add('typed-display');host.setAttribute('aria-label','Agent display');host.hidden=true;
  const head=el('header',{class:'display-head'},[el('div',{},[publisher,heading,source]),close]);
  const footer=el('footer',{class:'display-footer'},[previous,counter,following]);
  host.replaceChildren(context,head,body,footer,status);
  function current(){const list=queue.snapshot();return list.find(x=>x.key===selected)??list[0]??null;}
  function paginate(message){
    const height=bounds?.height||host.clientHeight||globalThis.innerHeight||1920;
    const width=bounds?.width||host.clientWidth||globalThis.innerWidth||1080;
    const short=height<760||width<650,medium=height<1100;
    const data=message.content;
    const count=base=>Math.max(1,Math.floor(base/(textScale*textScale)));
    if(message.type==='list')return chunks(data.items,count(short||height<1400?1:2));
    if(message.type==='table'){
      const rows=chunks(data.rows,count(short||height<1400?1:3)),columns=chunks(data.columns.map((column,index)=>({...column,index})).sort((a,b)=>a.priority-b.priority||a.index-b.index),Math.max(1,Math.floor((short?1:3)/textScale)));
      return rows.flatMap(rows=>columns.map(columns=>({rows,columns})));
    }
    if(message.type==='gallery')return data.images;
    if(message.type==='text'||message.type==='notify'){
      const font=(message.size==='read'?36:48)*textScale;
      const canvas=height>=1400&&width>=900;
      const availableWidth=Math.max(100,width-(canvas?120:48));
      const budget=Math.max(font*1.6,message.placement==='stage'?(canvas?1660:height-48)-(64*textScale*2.3+28*textScale*3.2+100*textScale+140):height-(28*textScale*1.5+36*textScale*1.2+65*textScale+76));
      const perLine=Math.max(2,Math.floor(availableWidth/(font*1.1)));
      const lineLimit=Math.max(1,Math.floor(budget/(font*1.45+20)));
      const out=[];let buffer='',column=0,lines=1;
      for(const char of (message.type==='text'?data.body:data.text).replace(/\r\n?/g,'\n')){
        const wrap=char==='\n'||column>=perLine;
        if(wrap&&lines>=lineLimit){out.push(buffer);buffer='';column=0;lines=1;}
        else if(wrap){lines++;column=0;}
        if(char==='\n'){if(buffer)buffer+=char;column=0;}
        else{buffer+=char;column++;}
      }
      if(buffer)out.push(buffer);return out.length?out:[''];
    }
    return [data];
  }
  function image(data,fit='contain'){
    if(!caps.imageAssets)return el('p',{class:'display-unavailable'},'Image display unavailable: no admitted asset bridge.');
    const error=el('p',{class:'display-unavailable',hidden:true},'Image unavailable');
    const picture=el('img',{class:'display-image fit-'+fit,src:'/api/display/assets/'+data.asset_id,
      alt:data.caption||'',loading:'lazy',decoding:'async',referrerpolicy:'no-referrer'});
    picture.addEventListener('error',()=>{error.hidden=false;picture.hidden=true;});
    return el('figure',{class:'display-picture'},[picture,data.caption?el('figcaption',{},data.caption):null,error]);
  }
  function native(entry,kind){
    const data=entry.message.content,available=kind==='media'?caps.localVideo:caps.localAudio;
    const label=kind==='media'?'Video':'Audio';
    if(!available)return el('p',{class:'display-unavailable'},label+' playback unavailable. The native bridge is not connected.');
    return el('div',{class:'display-native'},[el('p',{},'Registered '+label.toLowerCase()+' ready; playback has not started.'),
      Button('Play '+label.toLowerCase(),async()=>{
        const requestedIdentity=entry.key+'|'+JSON.stringify(entry.message);
        const stillCurrent=()=>!disposed&&allowed&&current()?.key===entry.key&&
          requestedIdentity===current()?.key+'|'+JSON.stringify(current()?.message);
        status.textContent='Requesting native playback…';
        try{
          const result=await emit(kind+'.play',{publisher:entry.publisher,id:entry.message.id,...data});
          if(!stillCurrent())return;
          status.textContent=result?.ok===true?'Native playback request accepted. Check the player status.':'Playback not started: native bridge refused.';
        }catch{if(stillCurrent())status.textContent='Playback not started: native bridge unavailable.';}
      })]);
  }
  function contents(entry){
    const {type,content}=entry.message,value=pages[page];
    if(type==='text')return content.format==='markdown'?renderDisplayMarkdown(value):[el('p',{class:'display-prose'},value)];
    if(type==='list')return [el('div',{class:'display-list'},value.length?value.map(item=>el('article',{class:'display-list-item'},[
      el('div',{class:'display-list-copy'},[el('h3',{title:item.title},item.title),item.subtitle?el('p',{class:'display-subtitle',title:item.subtitle},item.subtitle):null,
        item.source||item.time||item.link?el('p',{class:'display-item-meta'},[item.source,item.time,item.link?new URL(item.link).host:null].filter(Boolean).join(' · ')):null]),
      item.thumb_asset_id&&caps.imageAssets||item.link?el('div',{class:'display-list-visuals'},[
        item.thumb_asset_id&&caps.imageAssets?image({asset_id:item.thumb_asset_id}):null,item.link?QRLink(item.link):null]):null,
    ])):el('p',{},'No items to show.'))];
    if(type==='image')return [image(content,content.fit)];
    if(type==='gallery')return [image(value,content.fit)];
    if(type==='table')return [el('table',{class:'display-table'},[
      el('thead',{},el('tr',{},value.columns.map(c=>el('th',{scope:'col'},el('div',{class:'display-cell',title:c.label},c.label))))),
      el('tbody',{},value.rows.map(row=>el('tr',{},value.columns.map(c=>el('td',{},el('div',{class:'display-cell',title:row[c.index]},row[c.index])))))),
    ])];
    if(type==='notify')return [el('p',{class:'display-notice level-'+content.level},value)];
    return [native(entry,type)];
  }
  function render(){
    if(disposed)return;
    const entry=current();
    if(!entry||!allowed){host.hidden=true;if(!entry){selected=null;identity='';body.replaceChildren();}return;}
    const messageKey=entry.key+'|'+JSON.stringify(entry.message);
    if(!identity.startsWith(messageKey+'|'))page=0;
    selected=entry.key;pages=paginate(entry.message);page=Math.min(page,pages.length-1);
    const key=messageKey+'|'+page+'|'+JSON.stringify(pages[page]);
    if(identity!==key){
      host.setAttribute('data-size',entry.message.size);host.setAttribute('data-placement',entry.message.placement);host.setAttribute('data-compact',String((bounds?.height??1920)<600));
      heading.textContent=entry.message.title||titleFor[entry.message.type];heading.setAttribute('title',heading.textContent);publisher.textContent='From '+entry.publisher;
      source.textContent=entry.message.source;source.hidden=!entry.message.source;
      body.replaceChildren(...contents(entry));status.textContent='';identity=key;queueMicrotask(onLayout);
    }
    footer.hidden=entry.message.placement!=='stage'&&pages.length<2;
    counter.textContent=(page+1)+' / '+pages.length;
    previous.disabled=following.disabled=pages.length<2&&queue.snapshot().length<2;host.hidden=false;
  }
  function next(delta=1){
    const entry=current();if(!entry||!allowed)return false;
    const direction=delta<0?-1:1,list=queue.snapshot(),target=page+direction;
    if(target<0||target>=pages.length){
      selected=list[(list.findIndex(x=>x.key===entry.key)+direction+list.length)%list.length].key;
      identity='';page=0;
    }else page=target;
    render();return true;
  }
  return {
    queue,
    pageState(){return {page,total:pages.length};},
    fitHeight(maximum){
      if(typeof globalThis.getComputedStyle!=='function'||!host.isConnected)return maximum;
      const css=getComputedStyle(host),number=value=>Number.parseFloat(value)||0;
      const visible=Array.from(host.children).filter(x=>getComputedStyle(x).display!=='none');
      let used=number(css.paddingTop)+number(css.paddingBottom)+number(css.borderTopWidth)+number(css.borderBottomWidth)+Math.max(0,visible.length-1)*number(css.rowGap);
      for(const node of visible){
        if(node===body){
          const parts=Array.from(body.children);let extent=0;
          for(const part of parts){const style=getComputedStyle(part);extent+=part.getBoundingClientRect().height+number(style.marginTop)+number(style.marginBottom);}
          used+=extent;
        }else{const style=getComputedStyle(node);used+=node.getBoundingClientRect().height+number(style.marginTop)+number(style.marginBottom);}
      }
      return Math.min(maximum,Math.max(160,Math.ceil(used)));
    },
    setTextScale(value){
      if(![.85,1,1.25,1.5].includes(value))throw new TypeError('Unsupported text scale');
      host.setAttribute('data-text-scale',String(value));host.style.setProperty('--text-scale',String(value));
      if(value===textScale)return;textScale=value;identity='';page=0;render();
    },
    setContext({clock='',weather=''}={}){contextClock.textContent=clock;contextWeather.textContent=weather;},
    show(publisher,message){const id=queue.show(publisher,message);page=0;identity='';selected=id;render();return id;},
    apply(frame){queue.apply(frame);render();},
    tick:render,next,
    setVisible(value){allowed=value===true;render();},
    clear(publisher,id){queue.clear(publisher,id);render();},
    close(){queue.clearAll();render();},
    dispose(){disposed=true;queue.clearAll();host.replaceChildren();host.hidden=true;},
  };
}
