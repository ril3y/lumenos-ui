/* Which card may be confirmed while a stage run is on. Sits between the display surface (the foreground card it
 * placed), the display feed's `stage` ({publisher, id, revision, seconds} or null) and the card gate.
 *
 *   An ordinary card goes straight to the gate, as before.
 *   A stage card (the feed's stage names exactly the placed card) starts the stage layer and is withheld from the
 *   gate until the layer reports that app content is painted (ready); it then goes with stage:true, which the ACK
 *   reporter sends as card.stage so control can tell this receipt from a plain card's. Any teardown or failure
 *   withdraws it again.
 *   A card that has been a stage card is never confirmed as a plain card afterwards: without the layer its sound
 *   has no picture, so the receipt stays off and the OS stops the run.
 *
 * The run key carries the frame generation: control counts revisions from 1 again after a restart.
 * With no `stage` in the feed (an older OS) this is a pass-through. */
const keyOf=(card)=>JSON.stringify([card.generation,card.publisher,card.id,card.revision]);
/* The app's display name from its playing card ("Boo app" / "Boo is playing"), or ''. */
export function appName(message){
  const source=typeof message?.source==='string'?message.source.trim():'',title=typeof message?.title==='string'?message.title.trim():'';
  if(/\S app$/.test(source))return source.slice(0,-4).trim();
  if(/\S is playing$/.test(title))return title.slice(0,-11).trim();
  return source;
}
export function createStageCards({stage,gate,nameOf=()=>''}){
  let wanted=null,card=null,readyKey=null,usedKey=null,syncing=false,again=false;
  function pass(){
    const key=card?keyOf(card):null;
    const staged=!!(wanted&&card&&card.publisher===wanted.publisher&&card.id===wanted.id&&card.revision===wanted.revision);
    const pictureOnly=card?.pictureOnly===true;
    if(staged&&pictureOnly===(wanted.without_card===true)){
      usedKey=key;
      if(stage.key()!==null&&stage.key()!==key)stage.clear('superseded');
      stage.show({key,seconds:wanted.seconds,name:nameOf(card),...(pictureOnly?{withoutCard:true}:{})});
      const {publisher,id,revision,generation}=card;
      gate.set(readyKey===key?{publisher,id,revision,generation,stage:true}:null);return;
    }
    if(stage.key()!==null)stage.clear(wanted?'card-gone':'feed');
    gate.set(card&&!pictureOnly&&key!==usedKey?card:null);
  }
  function sync(){
    if(syncing){again=true;return;}
    syncing=true;try{do{again=false;pass();}while(again);}finally{syncing=false;}
  }
  return {
    card(value){card=value||null;sync();},          // display surface onCard
    feed(value){wanted=value||null;sync();},        // display bridge onStage
    ready(key){readyKey=key;sync();},               // stage onReady
    done(key){if(readyKey===key)readyKey=null;sync();},  // stage onDone
  };
}
