/* Face renderer (spec 6, Track R). Reparents the existing widget nodes into owner-placed containers; it
 * never re-implements a widget, so tick(), pollBrief, renderForecast and the weather/tides apps keep
 * working by id. Geometry and colour reach the DOM only through setProperty on whitelisted custom
 * properties; text only through textContent. Keep-clear guides and the two system slots draw no box:
 * the slots drive the display surface lanes and #cards, the guides are editor-only. */
import {normalizeFace,droppedAt,intersects} from './face-layout.js';
import {DEFAULT_FACE} from './face-default.js';
import {CATALOG} from './face-catalog.js';
import {initialCycle,step} from './face-cycle.js';
import {presenceSignal,boxShown,fadeMs} from './face-presence.js';
import {weatherView,forecastView} from './weather.js';
import {tideView} from './tides.js';
import {el} from './components.js';

const NODES={clock:['clock'],greeting:['greeting'],date:['date'],brief:['brief'],'weather-now':['weather','wxRange'],
  forecast:['forecast'],tides:['tideWidget'],wordmark:['logo']};
const FONTS={manrope:"'LumenOS Weather','Manrope',system-ui,sans-serif"};
const LADDER=['forecast','tides'];
// Clock "locale" is today's text (h:mm, no day period) so the default face stays pixel-identical.
export function formatTime(d,format='locale'){
  const h=d.getHours(),m=String(d.getMinutes()).padStart(2,'0');
  return format==='24h'?String(h).padStart(2,'0')+':'+m:`${(h%12)||12}:${m}`;
}
export function formatDate(d,style='long'){
  return d.toLocaleDateString(undefined,style==='short'?{weekday:'short',month:'short',day:'numeric'}:{weekday:'long',month:'long',day:'numeric'});
}
const hexRgb=(hex,alpha)=>`rgb(${[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).join(' ')} / ${alpha})`;

export function createFace({root=document.documentElement,screen,store,display=null,byId=id=>document.getElementById(id),
  setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=id=>clearTimeout(id)}){
  const tint=el('div',{class:'face-tint',id:'faceTint','aria-hidden':'true',hidden:true});
  const holder=el('div',{class:'face-unplaced',id:'faceUnplaced',hidden:true});
  screen.querySelector('.stars')?.after(tint)??screen.prepend(tint);screen.append(holder);
  // Where each widget lives in index.html, in document order: the immersive layout (and nothing else) puts them back.
  const homes=Object.values(NODES).flat().map(byId).filter(Boolean).map(node=>({node,parent:node.parentNode,next:node.nextSibling,hidden:node.hidden}))
    .sort((a,b)=>a.node.compareDocumentPosition?.(b.node)&4?-1:1);
  let current=null,built=null,server=false,boxes=[],fitKey='',lastContent='',builds=0,geometry={foreground:false,mode:'ambient',main:null},metrics=null;
  const mirror=()=>(root.getAttribute('data-layout')||'mirror')==='mirror';

  function apply(doc,tag=null){
    let plan,ok=doc!==null&&doc!==undefined;
    if(ok){try{plan=normalizeFace(doc);}catch(error){ok=false;console.warn('[face] invalid face; showing DEFAULT',error.error,error.at);}}
    if(!ok)plan=normalizeFace(DEFAULT_FACE);
    server=ok&&tag!==null;current={plan,key:JSON.stringify(plan.face),label:(ok?tag:'default')||'default'};
    layout();return plan;
  }
  /* The face places widgets on the mirror canvas (--u exists only under [data-layout="mirror"]). The immersive
     display style keeps today's header/footer layout: the face parks (widgets home, no boxes, no lanes, no
     [data-face]) and rebuilds when the layout returns to mirror. Idempotent: app.js calls it after each state poll. */
  function layout(){
    if(!current)return;
    if(!mirror()){park();return;}
    root.setAttribute('data-face',current.label);
    if(built===current.key)return;
    built=current.key;build(current.plan);
  }
  function park(){
    if(built===null&&!root.hasAttribute('data-face'))return;
    stage(false);for(const b of boxes)for(const t of b.timers.values())clearTimer(t);
    for(const h of homes.slice().reverse()){h.parent.insertBefore(h.node,h.next&&h.next.parentNode===h.parent?h.next:null);h.node.hidden=h.hidden;}
    for(const b of boxes)b.node.remove();
    boxes=[];built=null;fitKey='';metrics=null;geometry={foreground:false,mode:'ambient',main:null};
    root.removeAttribute('data-face');root.removeAttribute('data-face-colors');tint.hidden=true;
    for(const k of ['--main-x','--main-y','--main-w','--main-h'])root.style.removeProperty(k);
    display?.setLanes(null);
  }

  function build(plan){
    stage(false);for(const b of boxes)for(const t of b.timers.values())clearTimer(t);
    for(const ids of Object.values(NODES))for(const id of ids){const node=byId(id);if(node){holder.append(node);node.hidden=true;}}
    for(const b of boxes)b.node.remove();
    boxes=[];fitKey='';builds++;
    const anchor=byId('agentDisplay');
    const ordered=plan.boxes.slice().sort((a,b)=>a.z-b.z||a.index-b.index);
    for(const c of ordered){
      const node=el('div',{class:'face-box','data-box':c.id,'data-mode':c.mode,'data-align':c.align});
      for(const [k,v]of [['--bx',c.x],['--by',c.y],['--bw',c.w],['--bh',c.h],['--bz',c.z],['--xfade',(c.cycle?.crossfadeMs??0)+'ms']])node.style.setProperty(k,String(v));
      if(c.apps.some(a=>LADDER.includes(a.app))){node.setAttribute('data-ladder','');if(c.mode==='stack')node.classList.add('band-bottom');}
      const layers=c.apps.map(a=>{
        const layer=el('div',{class:'face-app','data-app':a.app});
        for(const [k,v]of Object.entries(a.opts))if(k!=='lines'&&k!=='days')layer.setAttribute('data-'+k.replace(/[A-Z]/g,x=>'-'+x.toLowerCase()),String(v));
        if(a.app==='brief')layer.style.setProperty('--lines',String(a.opts.lines));
        for(const id of NODES[a.app]??[]){const n=byId(id);if(n){n.hidden=false;layer.append(n);}}
        node.append(layer);return layer;
      });
      node.addEventListener('transitionend',e=>{const b=boxes.find(x=>x.node===node);if(e.target===node&&e.propertyName==='opacity'&&b&&!b.shown)node.classList.add('gone');});
      anchor?anchor.before(node):screen.append(node);
      boxes.push({c,node,layers,shown:null,cycle:initialCycle(),timers:new Map(),yielded:false});
    }
    applyTheme(plan.theme);
    const m=plan.lanes.main;for(const [k,v]of [['--main-x',m.x],['--main-y',m.y],['--main-w',m.w],['--main-h',m.h]])root.style.setProperty(k,String(v));
    display?.setLanes(plan.lanes);
    syncVisibility(true);fit();const g=geometry;geometry={foreground:false,mode:'ambient',main:null};onGeometry(g);
  }

  function applyTheme(t){
    const colors=t.colors;root.toggleAttribute('data-face-colors',!!colors);
    for(const k of ['ink','soft','accent'])colors?root.style.setProperty('--face-'+k,colors[k]):root.style.removeProperty('--face-'+k);
    root.style.setProperty('--face-font',FONTS[t.font]);root.style.setProperty('--clock-weight',String(t.clockWeight));
    if(t.tint){root.style.setProperty('--face-tint',hexRgb(t.tint.color,t.tint.alphaPct/100));tint.hidden=false;}
    else{root.style.removeProperty('--face-tint');tint.hidden=true;}
  }

  const appOf=name=>current?.plan.boxes.flatMap(b=>b.apps).find(a=>a.app===name)??null;
  const scale=()=>{const s=Number(root.getAttribute('data-text-scale'));return CATALOG.scales.includes(s)?s:1;};
  const visible=e=>e.getClientRects().length>0;
  const fits=(box)=>{const r=box.getBoundingClientRect();
    return [...box.querySelectorAll('.face-app:not([hidden]) > *')].filter(visible).map(e=>e.getBoundingClientRect())
      .every(p=>p.top>=r.top-0.5&&p.bottom<=r.bottom+0.5);};

  /* Fit (spec 6.2): 1 drop apps at dropAtScale, 2 app-internal ladders (forecast/tides data-fit, brief lines then 1),
     3 stack only: drop trailing apps until the rest fit, 4 clamp (the first app stays). Type never shrinks. */
  function fit(contentKey=''){
    lastContent=contentKey;if(built===null)return metrics;
    const s=scale(),key=[builds,contentKey,s,globalThis.innerWidth,globalThis.innerHeight].join('|');
    if(key===fitKey)return metrics;
    // A box that cannot be measured (display:none for a Stage) keeps its last fit, and the key stays uncached so
    // the next call (Stage end, next poll) fits it for real.
    let deferred=false;const out={scale:s,boxes:{}};
    for(const b of boxes){
      const {node,layers,c}=b,dropped=[];
      if(!node.clientHeight){deferred=true;out.boxes[c.id]=metrics?.boxes[c.id]??{fit:0,dropped:[]};continue;}
      layers.forEach((layer,i)=>{const drop=droppedAt(c.apps[i],s);layer.hidden=drop;drop?layer.setAttribute('data-drop','scale'):layer.removeAttribute('data-drop');if(drop)dropped.push(c.apps[i].app);});
      const brief=layers.find(l=>l.dataset.app==='brief');if(brief)brief.style.setProperty('--lines',String(c.apps[layers.indexOf(brief)].opts.lines));
      let level=0;
      if(node.hasAttribute('data-ladder')){
        for(level=0;level<=7;level++){level?node.setAttribute('data-fit',String(level)):node.removeAttribute('data-fit');if(fits(node))break;}
        level=Math.min(level,7);
      }
      if(c.mode==='stack'&&!fits(node)){
        if(brief&&!brief.hidden)brief.style.setProperty('--lines','1');
        for(let i=layers.length-1;i>0&&!fits(node);i--){
          if(layers[i].hidden||!layers.slice(0,i).some(l=>!l.hidden))continue;
          layers[i].hidden=true;layers[i].setAttribute('data-drop','fit');dropped.push(c.apps[i].app);
        }
      }
      out.boxes[c.id]={fit:level,dropped};
    }
    fitKey=deferred?'':key;metrics=out;store?.publish('face.metrics',out);return out;
  }

  function available(b){
    const state=store?.snapshot(),live=state?.conditionsStatus==='live';
    return b.c.apps.map((a,i)=>{
      if(b.layers[i].hidden)return false;
      if(a.app==='brief')return !!byId('brief')?.classList.contains('show')&&!!byId('brief').textContent.trim();
      if(a.app==='weather-now')return live;
      if(a.app==='forecast')return live&&forecastView(state).length>0;
      if(a.app==='tides')return live&&tideView(state).text!=='Tides unavailable';
      return true;
    });
  }
  function later(b,name,ms,fn){clearTimer(b.timers.get(name));b.timers.set(name,setTimer(()=>{b.timers.delete(name);fn();},ms+50));}
  function showLayer(b,index){
    b.layers.forEach((layer,i)=>{
      const on=i===index;
      // A layer never shown yet gets .off at once, so at most the active and the outgoing layer composite (spec 9).
      if(layer.classList.contains('on')===on){if(!on&&!layer.classList.contains('off')&&!b.timers.has('layer'+i))layer.classList.add('off');return;}
      if(on){clearTimer(b.timers.get('layer'+i));layer.classList.remove('off');layer.classList.add('on');}
      else{layer.classList.remove('on');later(b,'layer'+i,b.c.cycle.crossfadeMs,()=>layer.classList.add('off'));}
    });
  }

  // Presence visibility: opacity only; the box stops compositing (visibility:hidden) once a fade-out ends.
  function syncVisibility(initial=false){
    const sensors=store?.snapshot().sensors;
    for(const b of boxes){
      const shown=boxShown(b.c.visibility,{signal:presenceSignal(sensors,b.c.visibility.holdS)});
      if(shown===b.shown)continue;
      b.node.style.setProperty('--fade-ms',initial?'0ms':fadeMs(b.c.visibility,shown));
      b.shown=shown;b.node.classList.toggle('shown',shown);
      if(shown){clearTimer(b.timers.get('gone'));b.timers.delete('gone');b.node.classList.remove('gone');}
      else if(initial)b.node.classList.add('gone');
      else later(b,'gone',b.c.visibility.fadeOutMs,()=>{if(!b.shown)b.node.classList.add('gone');});
    }
  }

  function tick(now=new Date()){
    if(built===null)return;
    syncVisibility();
    const state=store?.snapshot()??{awake:true,quiet:false},stage=geometry.mode==='stage'&&geometry.foreground;
    for(const b of boxes){
      if(b.c.mode!=='cycle')continue;
      const paused=!state.awake||state.quiet?'sleep':stage||b.yielded||!b.shown?'hold':false;
      const next=step(b.cycle,now.getTime(),available(b),paused,b.c.cycle.dwellS);
      if(next.index!==b.cycle.index||b.layers.every(l=>!l.classList.contains('on')&&!l.classList.contains('off')))showLayer(b,next.index);
      b.cycle=next;
    }
    const bar=byId('stageClock'),temp=byId('stageTemp');
    if(bar){const t=formatTime(now,appOf('clock')?.opts.format);if(bar.textContent!==t)bar.textContent=t;}
    if(temp&&store){const t=weatherView(store.snapshot()).temperature;if(temp.textContent!==t)temp.textContent=t;}
  }

  /* Stage bar (spec 6.4): fixed geometry, content by role. The placed time/temp widgets (#clock, #weather) move
     into it for the Stage and back afterwards, so the Stage header is today's nodes at today's place; when the
     owner placed none, role-driven stand-ins (#stageClock/#stageTemp from the store) show instead. */
  let staged=[];
  function stage(on){
    for(const {node,parent,next}of staged)parent.insertBefore(node,next&&next.parentNode===parent?next:null);
    staged=[];if(!on)return;
    for(const [id,slot,stand]of [['clock','.stage-time','stageClock'],['weather','.stage-temp','stageWeather']]){
      const node=byId(id),placed=!!node?.parentNode?.classList?.contains('face-app')&&!node.parentNode.hidden;
      byId(stand).hidden=placed;
      if(placed){staged.push({node,parent:node.parentNode,next:node.nextSibling});byId('stageBar').querySelector(slot).prepend(node);}
    }
  }
  // Foreground yield (spec 6.4): boxes under the current Main lane, plus occludedByForeground apps, fade out.
  function onGeometry(g){
    if(built===null)return;
    const wasStage=geometry.foreground&&geometry.mode==='stage',isStage=g.foreground&&g.mode==='stage';
    geometry=g;if(wasStage!==isStage)stage(isStage);
    if(wasStage&&!isStage&&fitKey==='')fit(lastContent);  // boxes are measurable again: finish a fit deferred during the Stage
    for(const b of boxes){
      const y=g.foreground&&g.mode==='ambient'&&(!!g.main&&intersects(b.c,g.main)||b.c.apps.some(a=>CATALOG.occludedByForeground.includes(a.app)));
      if(y!==b.yielded){b.yielded=y;b.node.classList.toggle('yield',y);}
    }
  }

  return {
    apply,fit,tick,onGeometry,layout,
    /** Re-measure (fonts loaded, viewport resized). */
    refit(){fitKey='';return fit(lastContent);},
    /** The active plan; null while parked for the immersive layout (app.js then runs the legacy footer fit). */
    get plan(){return built===null?null:current.plan;},get metrics(){return metrics;},
    /** The face's wordmark option once a server face is active, else null (legacy settings.wordmark). */
    wordmark(){return server?appOf('wordmark')?.opts.show??'never':null;},
    clockFormat(){return appOf('clock')?.opts.format??'locale';},
    dateStyle(){return appOf('date')?.opts.style??'long';},
    forecastDays(){return appOf('forecast')?.opts.days??5;},
  };
}
