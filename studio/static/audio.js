'use strict';
(() => {
  let selectedAudio = null, mode = 'video', voices = [], projectId = null, moving = null;
  const players = new Map();
  let audioContext = null;
  const gainNodes = new WeakMap();
  const fields = {dialogueTitle:'title',dialogueText:'text',dialogueVoice:'voice_id',dialogueLanguage:'language',dialogueStart:'start',dialogueIn:'trim_start',dialogueOut:'trim_end',dialogueVolume:'volume',dialogueMuted:'muted'};
  const clip = () => project?.audio_clips?.find(c=>c.id===selectedAudio);
  const active = c => c && activeJob(c.id);
  const stale = c => !c.asset || ['text','voice_id','language'].some(k=>c[k]!==c.asset[k]);
  function show(tab) {
    mode=tab;
    if(tab==='audio')window.dispatchEvent(new Event('workspace-inspector'));
    paint();
  }
  window.addEventListener('workspace-audio-mode',()=>show('audio'));
  window.addEventListener('workspace-video-mode',()=>show('video'));
  $('videoTab').onclick=()=>show('video');
  $('dialogueTab').onclick=()=>show('audio');
  function waveform(c) {
    if(!c.asset?.waveform?.length)return `<span class="audio-placeholder">${window.StudioI18n.html("等待生成波形")}</span>`;
    const peaks=c.asset.waveform;
    const start=Math.floor(c.trim_start/c.asset.duration*peaks.length), end=Math.ceil(c.trim_end/c.asset.duration*peaks.length);
    return `<svg viewBox="0 0 ${Math.max(1,end-start)} 40" preserveAspectRatio="none" aria-hidden="true">${peaks.slice(start,end).map((v,i)=>`<path d="M${i} ${20-v*19}V${20+v*19}"/>`).join('')}</svg>`;
  }
  function paint() {
    const px = timelinePixels();
    if(!project)return;
    const clips=project.audio_clips||[], total=cutScenes().reduce((n,s)=>n+clipLength(s),0);
    const width=Math.max(200,total*px,...clips.map(c=>(c.start+clipLength(c))*px));
    $('dialogueTrack').style.width=`${width}px`;
    $('sourceTrack').style.width=`${width}px`;
    let offset=0;
    $('sourceTrack').innerHTML=cutScenes().map(s=>{
      const left=offset*px;offset+=clipLength(s);
      return `<button class="source-audio ${s.muted?'muted':''}" data-scene="${s.id}" draggable="true" title="${window.StudioI18n.html("{0} 原声{1}", [escapeHTML(s.title), s.muted?window.StudioI18n.t("（静音）"):''])}"><span>${s.muted?window.StudioI18n.t("静音"):s.media_id?window.StudioI18n.t("原声"):window.StudioI18n.t("待生成")} · ${escapeHTML(s.title)}</span><i class="source-line"></i></button>`;
    }).join('');
    $('dialogueTrack').innerHTML=clips.map((c,i)=>`<button class="dialogue-clip ${c.id===selectedAudio&&mode==='audio'?'active':''} ${c.muted?'muted':''}" data-audio="${c.id}" title="${escapeHTML(c.title)} · ${c.start.toFixed(2)}s"><span class="audio-name">${escapeHTML(c.title)} · ${active(c)?labels[active(c).status]:stale(c)?window.StudioI18n.t("待生成"):clipLength(c).toFixed(2)+'s'}</span><span class="reference-grip" data-reference-action draggable="true" data-reference-kind="dialogue" data-reference-id="${c.id}" role="button" tabindex="0" title="${window.StudioI18n.html("拖入 AI 对话框引用对白；点击添加引用")}" aria-label="${window.StudioI18n.html("引用对白 {0}", [escapeHTML(c.title)])}">↗</span>${waveform(c)}</button>`).join('') || `<span class="empty-audio-track">${window.StudioI18n.html("＋ 添加角色对白或旁白")}</span>`;
    const finishing = project.finishing || {sounds:[],subtitles:[]};
    for (const [id, items, subtitle] of [['soundtrackLane',finishing.sounds,false],['subtitleLane',finishing.subtitles,true]]) {
      $(id).style.width=`${Math.max(width,...items.map(c=>(c.start+(subtitle?c.end-c.start:clipLength(c)))*px))}px`;
      $(id).innerHTML=items.map(c=>`<button class="finishing-clip ${c.muted?'muted':''}" ${subtitle?`data-subtitle="${c.id}"`:`data-sound="${c.id}"`} title="${escapeHTML(subtitle?c.text:window.StudioTimeline?.soundAsset(c.asset_id)?.name||window.StudioI18n.t('配乐与音效'))}">${subtitle?escapeHTML(c.text):`<span class="sound-clip-name">${escapeHTML(window.StudioTimeline?.soundAsset(c.asset_id)?.name||window.StudioI18n.t('音频片段'))}</span>${waveform({...c,asset:window.StudioTimeline?.soundAsset(c.asset_id)})}<span class="audio-trim-handle" data-edge="in"></span><span class="audio-trim-handle" data-edge="out"></span>`}</button>`).join('');
      $(id).querySelectorAll('.finishing-clip').forEach((node,index)=>{
        const clip=items[index];node.style.left=`${clip.start*px}px`;node.style.width=`${Math.max(8,(subtitle?clip.end-clip.start:clipLength(clip))*px)}px`;
      });
    }
    let sourceOffset=0;
    $('sourceTrack').querySelectorAll('[data-scene]').forEach((node,i)=>{
      node.style.left=`${sourceOffset*px}px`;node.style.width=`${clipLength(cutScenes()[i])*px}px`;sourceOffset+=clipLength(cutScenes()[i]);
    });
    $('dialogueTrack').querySelectorAll('[data-audio]').forEach((node,i)=>{
      node.style.left=`${clips[i].start*px}px`;node.style.width=`${Math.max(8,clipLength(clips[i])*px)}px`;node.style.top=`${i%2*5}px`;
    });
    $('inspectorBody').hidden=mode==='audio';
    document.querySelector('.generation-footer').hidden=mode==='audio';
    $('dialogueInspector').hidden=mode!=='audio';
    $('inspectorTitle').textContent=mode==='audio'?window.StudioI18n.t("音频检查器"):window.StudioI18n.t("分镜设置");
    $('videoTab').classList.toggle('selected',mode==='video');
    $('dialogueTab').classList.toggle('selected',mode==='audio');
    $('speechStatus').textContent=speech?.provider==='demo'?window.StudioI18n.t("演示测试音"):speech?.ready?window.StudioI18n.t("已配置"):window.StudioI18n.t("尚未部署");
    $('speechStatus').title=window.StudioI18n.t(speech?.message || "")||'';
    document.querySelector('.speech-heading strong').textContent=speech?.provider==='local' ? speech.name : 'IndexTTS 2.5';
    const c=clip();
    $('dialogueFields').hidden=!c;$('dialogueEmpty').hidden=!!c;
    if(!c)return;
    const voiceSelect=$('dialogueVoice');
    const voiceOptions=`<option value="">${window.StudioI18n.html("选择参考音色")}</option>`+voices.map(v=>`<option value="${v.id}">${escapeHTML(v.name)} · ${v.duration.toFixed(1)}s</option>`).join('');
    if(voiceSelect.innerHTML!==voiceOptions)voiceSelect.innerHTML=voiceOptions;
    for(const [id,key] of Object.entries(fields)) {
      const node=$(id);
      if(key==='muted')node.checked=c[key];
      else if(document.activeElement!==node || key==='voice_id')node.value=key==='volume'?Math.round(c[key]*100):c[key]??'';
      node.disabled=agentLocked || (!!active(c)&&['text','voice_id','language'].includes(key));
    }
    $('deleteDialogue').disabled=agentLocked||!!active(c);
    $('generateDialogue').disabled=agentLocked||!!active(c)||!speech?.ready||!c.text||!c.voice_id;
    $('generateDialogue').textContent=active(c)?labels[active(c).status]:c.asset?window.StudioI18n.t("重新生成对白"):window.StudioI18n.t("生成对白");
    $('dialogueState').textContent=!speech?.ready?(window.StudioI18n.t(speech?.message || "")||window.StudioI18n.t("IndexTTS 2.5 尚未部署")):active(c)?window.StudioI18n.t("与视频任务共用队列，按顺序生成"):stale(c)?window.StudioI18n.t("文本、语言或音色改变后需要重新生成"):window.StudioI18n.t("已生成 · 拖动音轨片段调整时间线起点");
    const preview=$('dialoguePreview');preview.hidden=!c.asset_id;
    if(c.asset_id&&preview.getAttribute('src')!==`/audio/${c.asset_id}`)preview.src=`/audio/${c.asset_id}`;
    const ref=$('voicePreview');ref.hidden=!c.voice_id;
    if(c.voice_id&&ref.getAttribute('src')!==`/voices/${c.voice_id}`)ref.src=`/voices/${c.voice_id}`;
    $('addDialogue').disabled=agentLocked;$('uploadVoice').disabled=agentLocked||uploading;
  }
  window.addEventListener('language-change',paint);
  async function loadVoices(){const data=await api('/api/voices');voices=data.voices;speech=data.speech;paint();}
  window.addEventListener('workspace-state',()=>{
    if(projectId!==project.id){projectId=project.id;selectedAudio=null;for(const p of players.values())p.pause();players.clear();loadVoices().catch(e=>toast(e.message,true));}
    if(!clip())selectedAudio=project.audio_clips?.[0]?.id||null;
    if(!moving)paint();
  });
  $('addDialogue').onclick=()=>{
    if(agentLocked||!project)return;
    if((project.audio_clips?.length||0)>=100)return toast(window.StudioI18n.t("每个项目最多 100 条对白"),true);
    const start=cutScenes().slice(0,Math.max(0,cutScenes().findIndex(s=>s.id===selected))).reduce((n,s)=>n+clipLength(s),0);
    const c={id:crypto.randomUUID(),title:window.StudioI18n.t("对白 {0}", [(project.audio_clips?.length||0)+1]),text:'',voice_id:voices[0]?.id||null,language:'ZH',start,trim_start:0,trim_end:5,volume:1,muted:false,asset_id:null};
    (project.audio_clips??=[]).push(c);selectedAudio=c.id;edit();show('audio');$('dialogueText').focus();
  };
  for(const [id,key] of Object.entries(fields)) $(id).addEventListener(['text','title'].includes(key)?'input':'change',()=>{
    const c=clip();if(!c||agentLocked)return;
    let value=key==='muted'?$(id).checked:['start','trim_start','trim_end','volume'].includes(key)?Number($(id).value):$(id).value;
    if(key==='voice_id')value=value||null;
    if(key==='volume')value/=100;
    if(key==='start')value=Math.round(value*24)/24;
    const next={...c,[key]:value};
    if((typeof value==='number'&&!Number.isFinite(value)) || next.start<0 || next.start>3600 || next.volume<0 || next.volume>4 || next.trim_start<0 || next.trim_end<=next.trim_start || next.trim_end>(c.asset?.duration??3600)+.001) {$(id).value=key==='volume'?c[key]*100:c[key];return toast(window.StudioI18n.t("起点、裁切或音量超出有效范围"),true);}
    c[key]=value;edit();paint();
  });
  $('generateDialogue').onclick=action(async()=>{await persist();const c=clip();if(!c)return;const result=await api(`/api/projects/${project.id}/audio/generate`,{revision:project.revision,clip_ids:[c.id]});toast(result.job_ids.length?window.StudioI18n.t("对白已加入语音生成队列"):window.StudioI18n.t("对白已在队列中"));await refresh();});
  $('deleteDialogue').onclick=()=>{const c=clip();if(!c||active(c)||agentLocked)return;if(!confirm(window.StudioI18n.t("删除对白「{0}」？", [c.title])))return;project.audio_clips=project.audio_clips.filter(x=>x.id!==c.id);selectedAudio=project.audio_clips[0]?.id||null;edit();paint();};
  $('uploadVoice').onclick=()=>$('voiceFile').click();
  $('voiceFile').onchange=action(async()=>{
    const file=$('voiceFile').files[0];if(!file)return;
    if(file.size>30*1024**2)return toast(window.StudioI18n.t("参考音色最多 30MB"),true);
    uploading=true;paint();
    try {await persist();toast(window.StudioI18n.t("正在导入参考人声…"));const r=await fetch('/api/voices/upload',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name)},body:file});const data=await r.json();if(!r.ok)throw Error(window.StudioI18n.t(data.error || "")||window.StudioI18n.t("上传失败"));await loadVoices();const c=clip();if(c&&!active(c)){c.voice_id=data.id;edit();}toast(window.StudioI18n.t("参考音色已导入"));}
    finally{uploading=false;$('voiceFile').value='';paint();}
  });
  $('sourceTrack').onclick=e=>{const el=e.target.closest('[data-scene]');if(el){selectScene(el.dataset.scene);show('video');}};
  $('sceneList').addEventListener('click',()=>show('video'));
  $('timeline').addEventListener('click',()=>show('video'));
  $('dialogueTrack').addEventListener('pointerdown',e=>{
    if(e.target.closest('.reference-grip'))return;
    const el=e.target.closest('[data-audio]');if(!el||e.button!==0)return;
    selectedAudio=el.dataset.audio;show('audio');
    if(agentLocked)return;
    const c=clip();audioDragging=true;moving={id:c.id,x:e.clientX,start:c.start,pointer:e.pointerId};
    $('dialogueTrack').setPointerCapture(e.pointerId);e.preventDefault();
  });
  $('dialogueTrack').addEventListener('pointermove',e=>{
    const px = timelinePixels();
    if(!moving)return;const c=clip();if(!c)return;
    c.start=Math.min(3600,Math.max(0,Math.round((moving.start+(e.clientX-moving.x)/px)*24)/24));
    const el=$('dialogueTrack').querySelector(`[data-audio="${c.id}"]`);if(el)el.style.left=`${c.start*px}px`;
    $('dialogueStart').value=c.start.toFixed(3);
  });
  function drop(){if(!moving)return;const changed=clip()?.start!==moving.start;moving=null;audioDragging=false;if(changed)edit();paint();}
  $('dialogueTrack').addEventListener('pointerup',drop);$('dialogueTrack').addEventListener('pointercancel',drop);
  // Sync independent audio against absolute project time; no generated audio is simulated.
  function syncAudio(){
    const video=$('player'), s=current();
    const absolute=project&&s?cutScenes().slice(0,Math.max(0,cutScenes().indexOf(s))).reduce((n,c)=>n+clipLength(c),0)+video.currentTime-s.trim_start:0;
    const activeCues=(project?.finishing?.subtitles||[]).filter(c=>s?.media_id&&absolute>=c.start&&absolute<c.end);
    const caption=activeCues.map(c=>c.text.replace(/<[^>]*>/g,'')).join('\n');
    if($('subtitleOverlay').textContent!==caption)$('subtitleOverlay').textContent=caption;
    $('subtitleOverlay').hidden=!caption;
    const audible=new Set();
    const soundtrack=(project?.finishing?.sounds||[]).map(c=>({...c,id:'sound-'+c.id,url:`/sounds/${c.asset_id}`}));
    for(const c of [...(project?.audio_clips||[]),...soundtrack]) {
      if(!c.asset_id||c.muted||video.paused||video.seeking||!s?.media_id||absolute<c.start||absolute>=c.start+clipLength(c))continue;
      audible.add(c.id);let item=players.get(c.id);
      if(!item||item.assetId!==c.asset_id){item?.pause();item=new Audio(c.url||`/audio/${c.asset_id}`);item.assetId=c.asset_id;players.set(c.id,item);}
      if(!gainNodes.has(item)) {
        try {audioContext??=new AudioContext();const source=audioContext.createMediaElementSource(item), gain=audioContext.createGain();source.connect(gain).connect(audioContext.destination);gainNodes.set(item,gain);}catch{}
      }
      const gain=gainNodes.get(item);
      const elapsed=absolute-c.start, remaining=clipLength(c)-elapsed;
      const volume=c.volume*Math.min(1,c.fade_in?elapsed/c.fade_in:1,c.fade_out?remaining/c.fade_out:1);
      if(gain){gain.gain.value=volume;if(audioContext.state==='suspended')audioContext.resume().catch(()=>{});}else item.volume=Math.min(1,volume);
      item.playbackRate=video.playbackRate;
      const t=absolute-c.start+c.trim_start;
      if(Math.abs(item.currentTime-t)>.15)item.currentTime=t;
      if(item.paused)item.play().catch(()=>{});
    }
    for(const [id,item] of players)if(!audible.has(id))item.pause();
    requestAnimationFrame(syncAudio);
  }
  requestAnimationFrame(syncAudio);
  window.StudioAudioEditing = {paint,selection:()=>mode==='audio'&&selectedAudio?{kind:'dialogue',id:selectedAudio}:null,
    select(id){selectedAudio=id;show('audio');}};
})();
