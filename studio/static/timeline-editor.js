"use strict";

/** Timeline navigation and cut actions share the existing project/revision model. */
(() => {
  const frame = 1/24, video = $('player'), canvas = $('timelineCanvas');
  const minScale = .001, maxScale = 480, scaleKey = 'magentic.timeline-scale';
  let px = 40, fitting = false;
  try { const saved = JSON.parse(localStorage.getItem(scaleKey)); if(saved?.version===1 && Number.isFinite(saved.px) && saved.px>=minScale && saved.px<=maxScale){px=saved.px;fitting=!!saved.fit;} } catch {}
  const scroll = canvas.parentElement, handle = $('playheadHandle');
  const t = (key,args) => window.StudioI18n.t(key,args);
  let position=0, pending=null, scrubbing=null, audioSelection=null, moving=null, busy=false;
  let projectId=null, lastScene=null, rulerKey='', soundFiles=[];
  const round = value => Math.round(value*24)/24;
  const total = () => cutScenes().reduce((n,c)=>n+clipLength(c),0);
  const extent = () => Math.max(total(),...(project?.audio_clips||[]).map(c=>c.start+clipLength(c)),...(project?.finishing?.sounds||[]).map(c=>c.start+clipLength(c)),...(project?.finishing?.subtitles||[]).map(c=>c.end));
  const offset = id => {let time=0;for(const c of cutScenes()){if(c.id===id)return time;time+=clipLength(c);}return 0;};
  const timecode = value => {let f=Math.max(0,Math.round(value*24));const ff=f%24;f=Math.floor(f/24);return [Math.floor(f/3600),Math.floor(f/60)%60,f%60,ff].map(n=>String(n).padStart(2,'0')).join(':');};
  const selectedSound = () => audioSelection?.kind==='sound' ? project?.finishing?.sounds.find(c=>c.id===audioSelection.id) : null;
  const selectedSource = () => audioSelection?.kind==='source' ? project?.scenes.find(c=>c.id===audioSelection.id) : null;
  const file = id => soundFiles.find(f=>f.id===id);

  function paintRuler() {
    if(!project)return;
    const steps=[1/24,2/24,5/24,.5,1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200,18000,36000,72000,180000,360000];
    const step=steps.find(value=>value*px>=70)||steps.at(-1), end=extent();
    const first=Math.max(0,Math.floor((scroll.scrollLeft-70)/px/step)-1);
    const last=Math.min(Math.floor(end/step),Math.ceil((scroll.scrollLeft+scroll.clientWidth)/px/step)+1);
    const key=[px,step,first,last].join(':');
    canvas.style.setProperty('--timeline-grid-step',String(step*px)+'px');
    if(rulerKey===key)return;rulerKey=key;
    $('ruler').replaceChildren(...Array.from({length:Math.max(0,last-first+1)},(_,i)=>{
      const time=(first+i)*step;
      const label=step<1?timecode(time):time>=3600?timecode(time).slice(0,8):minute(time);
      const node=document.createElement('span');node.style.left=String(70+time*px)+'px';node.textContent=label;return node;
    }));
  }
  function paintScale() {
    if(!project)return;
    const style=getComputedStyle(scroll),view=Math.max(1,scroll.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight));
    if(fitting)px=Math.max(minScale,Math.min(maxScale,(view-131)/Math.max(extent(),1/24)));
    const width=70+extent()*px+61;
    canvas.style.width=String(Math.max(width,view))+'px';
    const cut=cutScenes();
    $('timeline').querySelectorAll('.timeline-clip').forEach((node,index)=>node.style.width=String(clipLength(cut[index])*px)+'px');
    $('timelineZoom').value=String(Math.log(px/minScale)/Math.log(maxScale/minScale)*100);
    $('timelineZoom').setAttribute('aria-valuetext',String(Math.round(px/40*10000)/100)+'%');
    $('timelineFit').setAttribute('aria-pressed',String(fitting));
    paintRuler();paintPosition();
  }
  function rememberScale() {try{localStorage.setItem(scaleKey,JSON.stringify({version:1,px,fit:fitting}));}catch{}}
  function zoom(value,anchor) {
    if(!project||scrubbing||moving||audioDragging||dragging)return;
    const origin=canvas.getBoundingClientRect().left-scroll.getBoundingClientRect().left+scroll.scrollLeft;
    const x=anchor??Math.max(origin+70,Math.min(scroll.clientWidth-20,origin+70+position*px-scroll.scrollLeft));
    const time=Math.max(0,(scroll.scrollLeft+x-origin-70)/px);
    fitting=false;px=Math.max(minScale,Math.min(maxScale,value));
    paintScale();window.StudioAudioEditing.paint();
    scroll.scrollLeft=Math.max(0,origin+70+time*px-x);paintRuler();rememberScale();
  }
  $('timelineZoomOut').onclick=()=>zoom(px/1.5);
  $('timelineZoomIn').onclick=()=>zoom(px*1.5);
  $('timelineZoom').oninput=()=>zoom(minScale*Math.pow(maxScale/minScale,Number($('timelineZoom').value)/100));
  $('timelineFit').onclick=()=>{if(!project||scrubbing||moving||audioDragging||dragging)return;fitting=true;paintScale();window.StudioAudioEditing.paint();scroll.scrollLeft=0;paintRuler();rememberScale();};
  scroll.addEventListener('scroll',paintRuler,{passive:true});
  scroll.addEventListener('wheel',event=>{if(!event.ctrlKey&&!event.metaKey)return;event.preventDefault();zoom(px*Math.exp(-Math.max(-200,Math.min(200,event.deltaY))*.006),event.clientX-scroll.getBoundingClientRect().left);},{passive:false});

  const dragType='application/x-magentic-timeline';
  const dropMarker=document.createElement('div');dropMarker.className='timeline-drop-indicator';dropMarker.hidden=true;canvas.append(dropMarker);
  let dragPayload=null,dropX=null,dropAt=0,dragFrame=null;
  function insertionIndex(clientX) {
    const time=(clientX-canvas.getBoundingClientRect().left-70)/px;
    let start=0;
    const cut=cutScenes();
    for(let index=0;index<cut.length;index++){if(time<start+clipLength(cut[index])/2)return index;start+=clipLength(cut[index]);}
    return cut.length;
  }
  function paintDrop(clientX) {
    dropAt=insertionIndex(clientX);
    const time=cutScenes().slice(0,dropAt).reduce((n,c)=>n+clipLength(c),0);
    dropMarker.style.left=String(70+time*px)+'px';dropMarker.hidden=false;
    scroll.classList.add('timeline-drop-active');
  }
  function hideDrop() {
    dropX=null;dropMarker.hidden=true;scroll.classList.remove('timeline-drop-active');
    if(dragFrame!==null)cancelAnimationFrame(dragFrame);dragFrame=null;
  }
  function autoScroll() {
    if(dropX===null){dragFrame=null;return;}
    const rect=scroll.getBoundingClientRect();
    const delta=dropX>rect.right-35?Math.min(22,(dropX-rect.right+35)/2):dropX<rect.left+55?-Math.min(22,(rect.left+55-dropX)/2):0;
    if(delta){scroll.scrollLeft+=delta;paintDrop(dropX);}
    dragFrame=requestAnimationFrame(autoScroll);
  }
  document.addEventListener('dragstart',event=>{
    if(!project||event.defaultPrevented)return;
    const item=event.target.closest('.media-item[data-media-id],.timeline-clip[data-scene],.scene-item[data-scene],.story-shot-heading[data-scene]');
    if(!item||event.target.closest('[data-reference-action]'))return;
    if(agentLocked||busy){event.preventDefault();return;}
    const scene=project.scenes.find(c=>c.id===(item.dataset.mediaShot||item.dataset.scene));
    if(!scene)return;
    const movingClip=item.classList.contains('timeline-clip');
    const media=item.dataset.mediaId||scene.media_id;
    if(!movingClip&&!media)return;
    dragPayload={project_id:project.id,scene_id:scene.id,media_id:media,kind:movingClip?'move':'media'};
    event.dataTransfer.setData(dragType,JSON.stringify(dragPayload));
    event.dataTransfer.effectAllowed='copyMove';dragging=scene.id;sequence=false;
  });
  const acceptsDrop=event=>!agentLocked&&!busy&&Array.from(event.dataTransfer?.types||[]).includes(dragType)&&event.target.closest('.timeline-track:not(.sound-row)');
  scroll.addEventListener('dragover',event=>{
    if(!acceptsDrop(event)){hideDrop();return;}
    event.preventDefault();event.dataTransfer.dropEffect=dragPayload?.kind==='move'?'move':'copy';
    dropX=event.clientX;paintDrop(dropX);if(dragFrame===null)dragFrame=requestAnimationFrame(autoScroll);
  });
  scroll.addEventListener('dragleave',event=>{if(!scroll.contains(event.relatedTarget))hideDrop();});
  scroll.addEventListener('drop',event=>{
    if(!acceptsDrop(event))return;
    event.preventDefault();event.stopPropagation();
    let payload;
    try{payload=JSON.parse(event.dataTransfer.getData(dragType));}catch{hideDrop();return;}
    const index=insertionIndex(event.clientX),before=cutScenes()[index]?.id||null;
    hideDrop();dragPayload=null;dragging=null;
    if(payload.project_id!==project.id){toast(t('项目已切换，请重新拖入素材'),true);return;}
    perform(async()=>{
      const identity=project.id;
      if(payload.kind==='move') {
        const old=project.timeline_order.indexOf(payload.scene_id);
        if(old<0)return;
        moveScene(payload.scene_id,index>old?index-1:index);await persist();return;
      }
      if(payload.kind!=='media')throw Error(t('视频素材无效'));
      const result=await api(`/api/projects/${identity}/edit/insert`,{revision:project.revision,scene_id:payload.scene_id,media_id:payload.media_id,before_scene_id:before});
      if(project.id!==identity)return;
      selected=result.clip_id;audioSelection=null;accept(result.state,true);seek(offset(selected));
      $('timeline').querySelector(`[data-scene="${selected}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  });
  document.addEventListener('dragend',()=>{dragging=null;dragPayload=null;hideDrop();});

  function paintPosition(follow=false) {
    position=Math.max(0,Math.min(total(),position));
    const x=70+position*px;
    $('timelinePlayhead').style.transform=`translateX(${x}px)`;
    $('timelineTime').textContent=timecode(position);
    handle.setAttribute('aria-valuemax',String(total()));
    handle.setAttribute('aria-valuenow',String(position));
    handle.setAttribute('aria-valuetext',timecode(position));
    if(follow && (x-scroll.scrollLeft>scroll.clientWidth-40 || x-scroll.scrollLeft<70)) scroll.scrollLeft=Math.max(0,x-scroll.clientWidth/2);
    updateActions();
  }
  function activeSelection() {return audioSelection || window.StudioAudioEditing.selection() || {kind:'video',id:selected};}
  function updateActions() {
    if(!project)return;
    const pick=activeSelection();
    let start=0,end=0,ready=false;
    if(['video','source'].includes(pick.kind)) {
      const c=project.scenes.find(s=>s.id===pick.id);
      if(c && project.timeline_order.includes(c.id)){start=offset(c.id);end=start+clipLength(c);ready=!!c.media_id&&!activeJob(c.id);}
    } else {
      const c=pick.kind==='sound'?project.finishing?.sounds.find(c=>c.id===pick.id):project.audio_clips.find(c=>c.id===pick.id);
      if(c){start=c.start;end=start+clipLength(c);ready=!!c.asset_id&&!activeJob(c.id);}
    }
    const enabled=ready&&position-start>=frame-.000001&&end-position>=frame-.000001&&!busy&&!agentLocked;
    $('splitClip').disabled=!enabled;$('splitAudio').disabled=!enabled;
    $('detachAudio').disabled=busy||agentLocked||!current()?.media_id||!project.timeline_order.includes(selected);
    $('detachSelectedAudio').disabled=busy||agentLocked;
  }
  function applySeek() {
    if(!pending || video.readyState<1 || video.seeking)return;
    const next=pending;
    // A src assignment can still report metadata from the previous clip.
    if(current()?.id!==next.scene || current()?.media_id!==next.media ||
       !video.currentSrc || new URL(video.currentSrc,location.href).pathname!==mediaURL(next.media))return;
    try {
      if(Math.abs(video.currentTime-next.source)>.0001){video.currentTime=next.source;return;}
      if(video.readyState<2)return;
      pending=null;
      position=next.absolute;
      paintPosition();
      if(next.play)video.play().catch(error=>toast(error.message,true));
    }catch{}
  }
  function seek(time,play=false) {
    if(!project)return;
    if(project.id!==projectId)workspaceChanged();
    window.dispatchEvent(new Event('timeline-seek'));
    time=Math.max(0,Math.min(total(),round(time)));
    let start=0, target=null;
    for(const c of cutScenes()) {if(time<start+clipLength(c)-.000001 || c===cutScenes().at(-1)){target=c;break;}start+=clipLength(c);}
    position=time;sequence=play;
    if(!target){pending=null;video.pause();paintPosition();return;}
    video.pause();
    pending=target.media_id?{scene:target.id,media:target.media_id,source:target.trim_start+Math.min(clipLength(target),Math.max(0,time-start)),absolute:time,play}:null;
    if(selected!==target.id)selectScene(target.id,true);
    if(target.media_id)applySeek();
    position=time;paintPosition();
  }
  function togglePlay() {
    if(!video.paused){sequence=false;video.pause();return;}
    let time=position>=total()-frame/2?0:position;
    let start=0, next=null;
    for(const c of cutScenes()) {if(c.media_id && start+clipLength(c)>time){next=c;time=Math.max(time,start);break;}start+=clipLength(c);}
    if(next)seek(time,true);
  }
  for(const event of ['loadedmetadata','loadeddata','canplay'])video.addEventListener(event,applySeek);
  video.addEventListener('error',()=>{pending=null;});
  for(const event of ['play','pause','ended'])video.addEventListener(event,()=>{
    $('playSequence').setAttribute('aria-pressed',String(!video.paused));
    $('playSequence').innerHTML=video.paused?icon('play'):'<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>';
  });
  $('playSequence').onclick=togglePlay;
  function tick() {
    const c=current();
    if(project && c?.media_id && !video.paused && !pending && !scrubbing && project.timeline_order.includes(c.id)) {
      position=offset(c.id)+Math.max(0,Math.min(clipLength(c),video.currentTime-c.trim_start));paintPosition(true);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  video.addEventListener('seeked',()=>{
    if(pending){applySeek();return;}
    const c=current();
    if(!pending&&!scrubbing&&c?.media_id&&project.timeline_order.includes(c.id)){position=offset(c.id)+Math.max(0,Math.min(clipLength(c),video.currentTime-c.trim_start));paintPosition();}
  });
  const timeAt = event => (event.clientX-canvas.getBoundingClientRect().left-70)/px;
  canvas.addEventListener('pointerdown',event=>{
    if(event.button!==0||!event.target.closest('#ruler,#playheadHandle'))return;
    scrubbing={pointer:event.pointerId,play:!video.paused};canvas.setPointerCapture(event.pointerId);
    seek(timeAt(event));event.preventDefault();
  });
  canvas.addEventListener('pointermove',event=>{if(scrubbing?.pointer===event.pointerId)seek(timeAt(event));});
  function dropScrub(event) {if(!scrubbing||event.pointerId!==scrubbing.pointer)return;const resume=scrubbing.play;scrubbing=null;if(resume)seek(position,true);}
  canvas.addEventListener('pointerup',dropScrub);canvas.addEventListener('pointercancel',()=>{scrubbing=null;});
  handle.onkeydown=event=>{
    let next=position;
    if(event.key==='ArrowLeft')next-=event.shiftKey?1:frame;
    else if(event.key==='ArrowRight')next+=event.shiftKey?1:frame;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=total();
    else return;
    event.preventDefault();seek(next);
  };

  async function perform(fn) {
    if(busy||agentLocked)return;
    busy=true;updateActions();$('clipAudioError').textContent='';
    try {await persist();await fn();}
    catch(error){if(audioSelection)$('clipAudioError').textContent=error.message;toast(error.message,true);}
    finally{busy=false;paintInspector();updateActions();}
  }
  async function command(args) {
    let result=null;
    await perform(async()=>{
      const identity=project.id;
      const cut=cutScenes(),index=cut.findIndex(c=>c.id===args.clip_id);
      const route=args.operation==='split'?'split':args.operation==='detach'?'detach-audio':'clipboard';
      const value=await api(`/api/projects/${identity}/edit/${route}`,{revision:project.revision,...args,scene_id:args.clip_id});
      if(project.id!==identity)return;
      result=value;
      if(args.operation==='copy')return;
      const kind=value.kind||(args.operation==='detach'?'sound':args.kind);
      value.kind=kind;
      if(kind==='video'&&value.clip_id)selected=value.clip_id;
      else if(kind==='video'&&['cut','delete'].includes(args.operation)&&selected===args.clip_id)selected=cut[index+1]?.id||cut[index-1]?.id||null;
      audioSelection=null;
      accept(value.state,true);
      if(kind==='video'){window.dispatchEvent(new Event('workspace-video-mode'));seek(value.clip_id?offset(value.clip_id):Math.min(position,total()));}
      else if(args.operation==='detach'||kind==='sound'){await loadSounds();if(value.clip_id)audioSelection={kind:'sound',id:value.clip_id};}
      else if(kind==='dialogue')window.StudioAudioEditing.select(value.clip_id||null);
      paintInspector();updateActions();
    });
    return result;
  }
  async function loadSounds() {
    const identity=project.id;
    const value=await api(`/api/projects/${identity}/finishing`);
    if(project.id!==identity)return;
    soundFiles=value.sound_assets;window.StudioAudioEditing.paint();paintInspector();
  }
  async function detach(id=selected) {
    const identity=project.id;
    const result=await api(`/api/projects/${identity}/edit/detach-audio`,{revision:project.revision,scene_id:id});
    if(project.id!==identity)return;
    accept(result.state,true);audioSelection={kind:'sound',id:result.clip_id};
    await loadSounds();window.dispatchEvent(new Event('workspace-inspector'));paintInspector();
    $('soundtrackLane').querySelector(`[data-sound="${result.clip_id}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  async function split() {
    let pick=activeSelection();
    if(pick.kind==='source'){await detach(pick.id);pick=audioSelection;}
    const time=position, identity=project.id;
    const result=await api(`/api/projects/${identity}/edit/split`,{revision:project.revision,kind:pick.kind,clip_id:pick.id,time});
    if(project.id!==identity)return;
    if(pick.kind==='video')selected=result.clip_id;
    accept(result.state,true);
    if(pick.kind==='sound')audioSelection={kind:'sound',id:result.clip_id};
    if(pick.kind==='dialogue')window.StudioAudioEditing.select(result.clip_id);
    seek(time);paintInspector();
  }
  $('splitClip').onclick=()=>perform(split);$('splitAudio').onclick=()=>perform(split);
  $('detachAudio').onclick=()=>perform(()=>detach());
  $('detachSelectedAudio').onclick=()=>perform(()=>detach(audioSelection.id));
  function fillInspector(c,source=false) {
    const values={clipAudioStart:source?offset(c.id):c.start,clipAudioIn:c.trim_start,clipAudioOut:c.trim_end,clipAudioVolume:Math.round((c.volume??1)*100)};
    for(const [id,value] of Object.entries(values)){if(document.activeElement!==$(id))$(id).value=Number(value.toFixed(4));$(id).disabled=busy||agentLocked||source;}
    $('clipAudioMuted').checked=c.muted;$('clipAudioMuted').disabled=busy||agentLocked;
  }
  function paintInspector() {
    const c=selectedSound()||selectedSource();
    if(!c){audioSelection=null;$('clipAudioInspector').hidden=true;return;}
    $('clipAudioInspector').hidden=false;$('inspectorBody').hidden=true;$('dialogueInspector').hidden=true;document.querySelector('.generation-footer').hidden=true;
    $('inspectorTitle').textContent=t('音频检查器');
    const source=audioSelection.kind==='source';
    $('clipAudioName').textContent=source?`${c.title} · ${t('原声')}`:file(c.asset_id)?.name||t('音频片段');
    fillInspector(c,source);
    $('detachSelectedAudio').hidden=!source;$('deleteAudioClip').hidden=source;
    $('deleteAudioClip').disabled=busy||agentLocked;
    document.querySelectorAll('.audio-selected').forEach(node=>node.classList.remove('audio-selected'));
    const node=$(source?'sourceTrack':'soundtrackLane').querySelector(source?`[data-scene="${c.id}"]`:`[data-sound="${c.id}"]`);
    node?.classList.add('audio-selected');
  }
  async function saveSound(next,remove=false) {
    const identity=project.id, finishing=structuredClone(project.finishing);
    finishing.sounds=remove?finishing.sounds.filter(c=>c.id!==next.id):finishing.sounds.map(c=>c.id===next.id?next:c);
    const result=await api(`/api/projects/${identity}/finishing`,{revision:project.revision,finishing},'PUT');
    if(project.id===identity)accept(result,true);
  }
  for(const [id,key] of [['clipAudioStart','start'],['clipAudioIn','trim_start'],['clipAudioOut','trim_end'],['clipAudioVolume','volume'],['clipAudioMuted','muted']]) {
    let fieldTimer;
    const commit=()=>{
      clearTimeout(fieldTimer);
      const captured=key==='muted'?$(id).checked:Number($(id).value);
      return perform(async()=>{
      const source=selectedSource();
      if(source){source.muted=captured;edit();await persist();paintInspector();return;}
      const c=selectedSound();if(!c)return;
      let value=captured;
      if(key==='volume')value/=100;
      if(['start','trim_start','trim_end'].includes(key))value=round(value);
      const next={...c,[key]:value}, length=clipLength(next);
      next.fade_in=Math.min(next.fade_in,length);next.fade_out=Math.min(next.fade_out,length);
      await saveSound(next);
      });
    };
    $(id).onchange=commit;
    $(id).oninput=()=>{clearTimeout(fieldTimer);fieldTimer=setTimeout(commit,300);};
  }
  $('deleteAudioClip').onclick=()=>perform(async()=>{const c=selectedSound();if(!c)return;audioSelection=null;await saveSound(c,true);window.dispatchEvent(new Event('workspace-video-mode'));});
  $('sourceTrack').onclick=event=>{
    const node=event.target.closest('[data-scene]');if(!node)return;
    audioSelection={kind:'source',id:node.dataset.scene};window.dispatchEvent(new Event('workspace-inspector'));paintInspector();updateActions();
  };
  $('soundtrackLane').onclick=null;
  $('soundtrackLane').addEventListener('pointerdown',event=>{
    const node=event.target.closest('[data-sound]');if(!node||event.button!==0)return;
    audioSelection={kind:'sound',id:node.dataset.sound};window.dispatchEvent(new Event('workspace-inspector'));paintInspector();
    if(agentLocked||busy)return;
    moving={pointer:event.pointerId,x:event.clientX,edge:event.target.dataset.edge,original:structuredClone(selectedSound()),draft:structuredClone(selectedSound())};
    audioDragging=true;$('soundtrackLane').setPointerCapture(event.pointerId);event.preventDefault();
  });
  $('soundtrackLane').addEventListener('pointermove',event=>{
    if(!moving||event.pointerId!==moving.pointer)return;
    const c=moving.original, delta=round((event.clientX-moving.x)/px), next=structuredClone(c), duration=file(c.asset_id)?.duration||c.trim_end;
    if(moving.edge==='in') {const shift=Math.max(-c.start,-c.trim_start,Math.min(clipLength(c)-frame,delta));next.start=round(c.start+shift);next.trim_start=round(c.trim_start+shift);}
    else if(moving.edge==='out')next.trim_end=round(Math.min(duration,Math.max(c.trim_start+frame,c.trim_end+delta)));
    else next.start=Math.max(0,Math.min(3600,round(c.start+delta)));
    next.fade_in=Math.min(next.fade_in,clipLength(next));next.fade_out=Math.min(next.fade_out,clipLength(next));moving.draft=next;
    const node=$('soundtrackLane').querySelector(`[data-sound="${next.id}"]`);if(node){node.style.left=`${next.start*px}px`;node.style.width=`${clipLength(next)*px}px`;}
    fillInspector(next);
  });
  $('soundtrackLane').addEventListener('pointerup',()=>{
    if(!moving)return;const next=moving.draft,changed=JSON.stringify(next)!==JSON.stringify(moving.original);moving=null;
    if(changed)perform(async()=>{try{await saveSound(next);}finally{audioDragging=false;}});else {audioDragging=false;paintInspector();}
  });
  $('soundtrackLane').addEventListener('pointercancel',()=>{moving=null;audioDragging=false;window.StudioAudioEditing.paint();paintInspector();});
  $('dialogueTrack').addEventListener('pointerdown',()=>{audioSelection=null;$('clipAudioInspector').hidden=true;updateActions();});
  for(const id of ['sceneList','timeline'])$(id).addEventListener('click',()=>{audioSelection=null;$('clipAudioInspector').hidden=true;});
  $('videoTab').addEventListener('click',()=>{audioSelection=null;$('clipAudioInspector').hidden=true;});
  $('dialogueTab').addEventListener('click',()=>{audioSelection=null;$('clipAudioInspector').hidden=true;});
  function workspaceChanged() {
    if(!project)return;
    if(project.id!==projectId){projectId=project.id;position=0;pending=null;audioSelection=null;soundFiles=[];rulerKey='';loadSounds().catch(()=>{});}
    if(selected!==lastScene && !pending)position=offset(selected);lastScene=selected;
    const oldScale=px;paintScale();if(oldScale!==px)window.StudioAudioEditing.paint();
    if(!moving)paintInspector();paintPosition();
  }
  window.addEventListener('workspace-state',workspaceChanged);
  window.addEventListener('language-change',()=>{paintInspector();paintPosition();});
  document.addEventListener('keydown',event=>{
    if(event.isComposing||document.querySelector('dialog[open]')||document.body.dataset.workspace!=='edit' && document.querySelector('[data-workspace="edit"]')?.getAttribute('aria-pressed')!=='true')return;
    if(event.target.closest('input,textarea,select,[contenteditable=true]'))return;
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='b'){event.preventDefault();if(!$('splitClip').disabled)perform(split);}
    else if(event.code==='Space'&&(!event.target.closest('button')||event.target===handle)){event.preventDefault();togglePlay();}
  });
  new ResizeObserver(()=>{if(project){paintScale();window.StudioAudioEditing.paint();}}).observe(scroll);
  window.StudioTimeline={seek,zoom,command,get isBusy(){return busy;},get pixelsPerSecond(){return px;},get position(){return position;},get hasPendingSeek(){return !!pending;},get selection(){return audioSelection;},get isScrubbing(){return !!scrubbing;},soundAsset:file};
  if(project)workspaceChanged();
})();
