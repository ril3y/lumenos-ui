/* Typed display surface. Only normalized data enters the component tree.
 * No network, browser navigation, autoplay, DOM video/audio or native authority.
 */
import {el,Button,QRLink} from './components.js';
import {renderDisplayMarkdown} from './markdown.js';
import {createDisplayQueue} from './display-state.js';

const chunks=(values,n)=>{const out=[];for(let i=0;i<values.length;i+=n)out.push(values.slice(i,i+n));return out.length?out:[[]];};
// Table columns by content, not equal shares: each column's width is estimated from its
// longest cell (capped so one long cell wraps instead of starving the rest). Columns go in
// priority order onto as few pages as fit; later pages repeat the first column so every
// row keeps its label.
const CELL_PAD=24,CHAR_EM=.56;
export function tableColumns(data,width,font,short=false){
  const columns=data.columns.map((column,index)=>{
    const longest=Math.max(Array.from(column.label).length*.6,...data.rows.map(row=>Array.from(row[index]??'').length));
    return {...column,index,want:Math.min(width*.6,Math.max(3,longest)*font*CHAR_EM+CELL_PAD)};
  }).sort((a,b)=>a.priority-b.priority||a.index-b.index);
  const key=columns[0],pages=[];let page=[],used=0;
  for(const column of columns){
    if(page.length&&(short||used+column.want>width)){
      pages.push(page);
      const repeat=!short&&key.want+column.want<=width;
      page=repeat?[key]:[];used=repeat?key.want:0;
    }
    page.push(column);used+=column.want;
  }
  pages.push(page);
  return pages.map(page=>{const total=page.reduce((sum,c)=>sum+c.want,0);
    return page.map(c=>({...c,share:Math.round(1000*c.want/total)/10}));});
}
// A title the notice text already opens with, as a whole phrase, is not repeated: "Tea is
// ready" + "Tea is ready — remove the leaves" echoes; "Car" + "Carbon monoxide" does not.
export function echoes(text,title){
  if(!title)return true;
  const t=text.toLowerCase(),head=title.toLowerCase();
  return t===head||t.startsWith(head)&&!/^[\p{L}\p{N}\p{M}]/u.test(t.slice(head.length));
}
const titleFor={text:'Message',list:'List',image:'Image',gallery:'Gallery',table:'Table',media:'Video',audio:'Sound',notify:'Notice'};
export function createDisplayCard({host,clock=()=>performance.now(),capabilities={},emit=()=>({ok:false}),onDismiss=()=>{},bounds=null,onLayout=()=>{},remainingFor=null}) {
  const queue=createDisplayQueue({clock});
  const caps=Object.freeze({imageAssets:capabilities.imageAssets===true,galleryAssets:capabilities.imageAssets===true&&capabilities.galleryAssets===true,
                            localVideo:capabilities.localVideo===true,
                            localAudio:capabilities.localAudio===true});
  let selected=null,page=0,identity='',disposed=false,allowed=true,pages=[],textScale=1,pageSince=clock(),dotsKey='',fitCap=Infinity,fitFor='',textLines=0;
  const contextClock=el('span'),contextWeather=el('span');
  const context=el('div',{class:'display-context','aria-label':'Mirror context'},[contextClock,contextWeather]);
  const heading=el('h2'),publisher=el('p',{class:'display-publisher'}),source=el('p',{class:'display-source'});
  const body=el('div',{class:'display-body'}),counter=el('span',{class:'display-counter'}),status=el('p',{class:'display-status','aria-live':'polite'});
  const dots=el('span',{class:'display-dots','aria-hidden':'true'}),lifetime=el('div',{class:'display-lifetime','aria-hidden':'true'});
  const close=Button('Close',()=>{const entry=current();if(entry){queue.dismiss(entry.publisher,entry.message.id);onDismiss(entry.publisher,entry.message.id);}render();});
  const previous=Button('Previous',()=>next(-1)),following=Button('Next',()=>next(1));
  host.classList.add('typed-display');host.setAttribute('aria-label','Agent display');host.hidden=true;
  const head=el('header',{class:'display-head'},[el('div',{},[publisher,heading,source]),close]);
  const footer=el('footer',{class:'display-footer'},[previous,dots,counter,following]);
  host.replaceChildren(lifetime,context,head,body,footer,status);
  // Re-check fit once Manrope has loaded: fallback metrics can under-measure a page.
  globalThis.document?.fonts?.ready?.then?.(()=>{if(!disposed)render();});
  function current(){const list=queue.snapshot();return list.find(x=>x.key===selected)??list[0]??null;}
  function paginate(message){
    const height=bounds?.height||host.clientHeight||globalThis.innerHeight||1920;
    const width=bounds?.width||host.clientWidth||globalThis.innerWidth||1080;
    const short=height<760||width<650,medium=height<1100;
    const data=message.content;
    const count=base=>Math.max(1,Math.floor(base/(textScale*textScale)));
    if(message.type==='list'){
      const read=message.size==='read',row=(read?36*1.3*2+28*1.4+28:48*1.2*2+28*1.4+32)*textScale;
      const chrome=(48*1.2*2+28*1.4+72)*textScale;
      return chunks(data.items,Math.max(1,Math.min(read?7:5,fitCap,Math.floor((height-chrome)/row))));
    }
    if(message.type==='table'){
      const font=(message.size==='read'?36:48)*textScale,rowHeight=font*1.32+21,headerRow=28*textScale*1.4+21;
      const fit=Math.floor((height-200*textScale-headerRow)/rowHeight);
      const rows=chunks(data.rows,Math.max(1,Math.min(message.size==='read'?20:12,fitCap,fit)));
      return rows.flatMap(rows=>tableColumns(data,width,font,short).map(columns=>({rows,columns})));
    }
    if(message.type==='gallery')return data.images;
    if(message.type==='notify')return [data.text];
    if(message.type==='text'){
      const font=(message.size==='read'?36:48)*textScale;
      const canvas=height>=1400&&width>=900;
      const availableWidth=Math.max(100,width-(canvas?120:48));
      const stage=message.placement==='stage';
      // Ambient cards: title (≤2 lines), padding and page dots take ~200 px at 1x; the rest is body.
      const budget=Math.max(font*1.6,stage?(canvas?1660:height-48)-(64*textScale*2.3+28*textScale*3.2+100*textScale+140):height-200*textScale);
      const perLine=Math.max(2,Math.floor((stage?availableWidth:width)/(font*(stage?1.1:0.58))));
      const lineLimit=Math.max(1,Math.min(fitCap,Math.floor(budget/(font*(stage?1.45:1.32)+(stage?20:0)))));textLines=lineLimit;
      const out=[];let buffer='',column=0,lines=1;
      for(const char of data.body.replace(/\r\n?/g,'\n')){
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
  function image(data,fit='contain',allowed=caps.imageAssets){
    if(!allowed)return el('p',{class:'display-unavailable'},data.caption?data.caption:'Image unavailable right now.');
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
    if(type==='gallery')return [image(value,content.fit,caps.galleryAssets)];
    if(type==='table')return [el('table',{class:'display-table'},[
      el('colgroup',{},value.columns.map(c=>{const col=el('col');col.style.width=c.share+'%';return col;})),
      el('thead',{},el('tr',{},value.columns.map(c=>el('th',{scope:'col'},el('div',{class:'display-cell',title:c.label},c.label))))),
      el('tbody',{},value.rows.map(row=>el('tr',{},value.columns.map(c=>el('td',{},el('div',{class:'display-cell',title:row[c.index]},row[c.index])))))),
    ])];
    // A notification has no heading of its own outside the Stage, so its title leads the
    // line and its source follows in quiet type; nothing the publisher sent is dropped.
    if(type==='notify'){const {source:from,placement}=entry.message,inline=placement!=='stage';
      const title=echoes(value,entry.message.title)?'':entry.message.title;
      return [el('p',{class:'display-notice level-'+content.level},el('span',{class:'display-notice-text'},[
        inline&&title?el('strong',{class:'display-notice-title'},title):null,inline&&title?' ':null,value,
        inline&&from?el('span',{class:'display-notice-source'},' · '+from):null]))];}
    return [native(entry,type)];
  }
  function render(){
    if(disposed)return;
    const entry=current();
    if(!entry||!allowed){host.hidden=true;if(!entry){selected=null;identity='';body.replaceChildren();}return;}
    const messageKey=entry.key+'|'+JSON.stringify(entry.message);
    if(!identity.startsWith(messageKey+'|')){page=0;pageSince=clock();}
    if(fitFor!==messageKey){fitFor=messageKey;fitCap=Infinity;}
    selected=entry.key;pages=paginate(entry.message);page=Math.min(page,pages.length-1);
    // No touch on a mirror: multi-page content advances on its own (brief: lists 10 s, text 12 s).
    const period=entry.message.type==='text'?12000:10000;
    if(pages.length>1&&clock()-pageSince>=period){page=(page+1)%pages.length;pageSince=clock();}
    // The owner of the lifetime is the outer queue (the surface); a re-created window must never refill it.
    const outer=typeof remainingFor==='function'?remainingFor(entry.publisher,entry.message.id):null;
    const remaining=Number.isFinite(outer)?Math.min(outer,entry.remaining_ms):entry.remaining_ms;
    lifetime.style.setProperty('--lifetime',String(Math.max(0,Math.min(1,remaining/(entry.message.ttl_s*1000)))));
    const key=messageKey+'|'+page+'|'+JSON.stringify(pages[page]);
    if(identity!==key){
      host.setAttribute('data-size',entry.message.size);host.setAttribute('data-placement',entry.message.placement);host.setAttribute('data-type',entry.message.type);host.setAttribute('data-compact',String((bounds?.height??1920)<600));
      heading.textContent=entry.message.title||titleFor[entry.message.type];heading.setAttribute('title',heading.textContent);publisher.textContent='';host.setAttribute('data-publisher',entry.publisher);
      source.textContent=entry.message.source;source.hidden=!entry.message.source;
      body.replaceChildren(...contents(entry));status.textContent='';identity=key;
      queueMicrotask(onLayout);
    }
    footer.hidden=entry.message.placement!=='stage'&&pages.length<2;
    // Estimates choose rows per page; the real layout has the last word. Once the window is in
    // the document, a list or table page that overflows shows one row fewer (never smaller type).
    const perPage=entry.message.type==='list'?pages[page].length:entry.message.type==='table'?pages[page].rows.length:entry.message.type==='text'?textLines:0;
    if(perPage>1&&host.isConnected&&host.clientHeight>0&&(host.scrollHeight>host.clientHeight+1||body.scrollHeight>body.clientHeight+1)){fitCap=perPage-1;identity='';page=0;return render();}
    counter.textContent=(page+1)+' / '+pages.length;counter.setAttribute('aria-label','Page '+(page+1)+' of '+pages.length);
    // At most seven dots: a sliding window keeps the active one inside the card.
    if(dotsKey!==page+'/'+pages.length){const shown=Math.min(7,pages.length),start=Math.max(0,Math.min(page-3,pages.length-shown));
      dots.replaceChildren(...Array.from({length:shown},(_,i)=>el('i',{class:start+i===page?'on':''})));dotsKey=page+'/'+pages.length;}
    footer.setAttribute('data-pages',String(pages.length));
    previous.disabled=following.disabled=pages.length<2&&queue.snapshot().length<2;host.hidden=false;
  }
  function next(delta=1){
    const entry=current();if(!entry||!allowed)return false;
    const direction=delta<0?-1:1,list=queue.snapshot(),target=page+direction;
    if(target<0||target>=pages.length){
      selected=list[(list.findIndex(x=>x.key===entry.key)+direction+list.length)%list.length].key;
      identity='';page=0;
    }else page=target;
    pageSince=clock();render();return true;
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
