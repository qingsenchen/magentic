'use strict';
const $ = id => document.getElementById(id);
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
let project = null, projects = [], jobs = [], selected = null, dirty = false;
let savePromise = null, saveTimer = null, editVersion = 0, pollBusy = false;
let lastServer = null, shownScene = null, shownMedia = null, toastTimer = null;
let audioDragging = false;
let referenceDragging = false;
let agentLocked = false;
let speech = null;
let generatorCapabilities = [];
let localVideo = null;
let videoModels = [], selectedVideoModel = null;
let remoteVideo = null;
let generationPaused = false;
let generationControlBusy = false;
const agentDisabledControls = new Map();
let sequence = false, connected = true, provider = 'demo', uploading = false;
const labels = {get queued() { return window.StudioI18n.t("排队中"); },get running() { return window.StudioI18n.t("生成中"); },get complete() { return window.StudioI18n.t("已完成"); },get failed() { return window.StudioI18n.t("失败"); },get cancelled() { return window.StudioI18n.t("已移除"); }};
const mediaURL = id => `/media/${id}`;
const minute = seconds => `${String(Math.floor(seconds / 60)).padStart(2,'0')}:${String(Math.floor(seconds % 60)).padStart(2,'0')}`;
const clipLength = s => (s.trim_end ?? 5) - (s.trim_start ?? 0);
const timelinePixels = () => window.StudioTimeline?.pixelsPerSecond || 40;
const cutScenes = () => (project?.timeline_order || project?.scenes.map(s=>s.id) || []).map(id=>project.scenes.find(s=>s.id===id)).filter(Boolean);
const current = () => project?.scenes.find(s => s.id === selected);
const activeJob = sid => jobs.find(j => j.project_id === project.id && j.scene_id === sid && (['queued','running'].includes(j.status) || (j.status==='failed' && j.remote_task_id && ['waiting','in_progress','success'].includes(j.remote_status))));
const relevantJob = sid => jobs.find(j => j.project_id === project.id && j.scene_id === sid);
const cleanAudio = p => (p.audio_clips || []).map(({asset,...c}) => c);
const editable = p => JSON.stringify({audio_clips:cleanAudio(p),name:p.name,story:p.story,timeline_order:p.timeline_order,scenes:p.scenes.map(s => ({id:s.id,title:s.title,prompt:s.prompt,seed:s.seed,steps:s.steps,trim_start:s.trim_start,trim_end:s.trim_end,muted:s.muted,chapter:s.chapter||'',purpose:s.purpose||'',camera:s.camera||''}))});

async function api(path, body, method = 'POST') {
  const options = body === undefined ? {} : {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(path,options);
  const data = await response.json();
  if (!response.ok) { const err = new Error(window.StudioI18n.t(data.error || "") || window.StudioI18n.t("请求失败")); err.status = response.status; throw err; }
  return data;
}
function toast(message, error = false) {
  $('toast').textContent = message; $('toast').classList.toggle('error',error); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; },error ? 8000 : 4200);
}
const action = fn => async (...args) => { try { await fn(...args); } catch (err) { toast(err.message,true); } };

function mergeMedia(incoming) {
  project.bound_asset_versions = incoming.bound_asset_versions; project.assets = incoming.assets; project.shot_bindings = incoming.shot_bindings;
  for (const clip of project.audio_clips || []) {
    const remote = incoming.audio_clips?.find(c=>c.id===clip.id);
    const previous = lastServer?.audio_clips?.find(c=>c.id===clip.id);
    if(remote && (!previous || clip.asset_id===previous.asset_id)) {
      if(remote.asset_id!==clip.asset_id){clip.trim_start=remote.trim_start;clip.trim_end=remote.trim_end;}
      clip.asset_id=remote.asset_id;clip.asset=remote.asset;
    }
  }
  for (const scene of project.scenes) {
    const remote = incoming.scenes.find(s => s.id === scene.id);
    const previous = lastServer?.scenes.find(s => s.id === scene.id);
    if (remote && (!previous || scene.media_id === previous.media_id)) {
      if (remote.media_id !== scene.media_id) {scene.trim_start=remote.trim_start;scene.trim_end=remote.trim_end;}
      scene.media_id = remote.media_id; scene.media = remote.media;
      scene.candidates = remote.candidates;
    }
  }
}
function accept(data, force = false) {
  videoModels=data.video_models||[]; selectedVideoModel=data.video_model||null;
  generationPaused = !!data.generation_paused;
  generatorCapabilities = data.generator_capabilities || []; localVideo = data.local_video || null; remoteVideo = data.video_api || null;
  projects = data.projects; jobs = data.jobs; provider = data.provider || provider; speech = data.speech || speech;
  if (!project || force || (!dirty && !savePromise)) project = data.project;
  else { mergeMedia(data.project); if (!savePromise && editable(lastServer) === editable(data.project)) project.revision = data.project.revision; }
  lastServer = structuredClone(data.project);
  if (!project.scenes.some(s => s.id === selected)) selected = project.timeline_order[0] || null;
  render();
}

function edit() {
  if (agentLocked) return;
  dirty = true; editVersion++; $('saveState').textContent = window.StudioI18n.t("正在保存…");
  clearTimeout(saveTimer); saveTimer = setTimeout(() => persist().catch(err => toast(err.message,true)),650);
  renderLists(); renderControls();
}
async function persist() {
  clearTimeout(saveTimer);
  if (savePromise) { await savePromise; return dirty ? persist() : undefined; }
  if (!dirty) return;
  savePromise = (async () => {
    let retry = false;
    while (dirty) {
      const version = editVersion;
      const payload = structuredClone(project);
      try {
        const data = await api(`/api/projects/${project.id}`,payload,'PUT');
        project.revision = data.project.revision;
        mergeMedia(data.project); lastServer = structuredClone(data.project);
        projects = data.projects; jobs = data.jobs; provider = data.provider || provider; speech = data.speech || speech;
        if (editVersion === version) dirty = false;
        retry = false;
      } catch (error) {
        if (error.status === 409 && !retry) {
          const fresh = await api(`/api/state?project=${project.id}`);
          if (editable(lastServer) === editable(fresh.project)) {
            mergeMedia(fresh.project); project.revision = fresh.project.revision;
            lastServer = structuredClone(fresh.project); jobs = fresh.jobs; retry = true; continue;
          }
        }
        $('saveState').textContent = window.StudioI18n.t("保存失败 · 输入已保留");
        throw error;
      }
    }
    $('saveState').textContent = window.StudioI18n.t("已保存到本机"); render();
  })();
  try { await savePromise; } finally { savePromise = null; }
}

function status(scene) {
  const job = activeJob(scene.id);
  if (job?.status === 'failed' && job.remote_status === 'success') return {key:'failed',text:window.StudioI18n.t("平台已完成 · 素材待恢复")};
  if (job?.status === 'failed' && ['waiting','in_progress'].includes(job.remote_status)) return {key:'running',text:window.StudioI18n.t("平台生成中")};
  if (job) return {key:job.generation_paused ? "paused" : job.status,text:job.generation_paused ? window.StudioI18n.t("已暂停") : labels[job.status]};
  if (scene.media_id) {
    const stale = scene.media && scene.media.prompt !== '__import__' && (scene.prompt !== scene.media.prompt || (scene.seed && scene.seed !== scene.media.seed));
    return {key:'complete',text:stale?window.StudioI18n.t("已采用 · 描述有修改"):window.StudioI18n.t("已完成")};
  }
  if (relevantJob(scene.id)?.status === 'failed') return {key:'failed',text:window.StudioI18n.t("生成失败")};
  if (relevantJob(scene.id)?.status === 'cancelled') return {key:'cancelled',text:window.StudioI18n.t("已取消")};
  return {key:'idle',text:window.StudioI18n.t("待生成")};
}

function renderLists() {
  if (!project) return;
  const done = project.scenes.filter(s => status(s).key === 'complete').length;
  $('sceneCount').textContent = project.scenes.length;
  $('readyCount').textContent = window.StudioI18n.t("{0} 已完成", [done]);
  $('durationLabel').textContent = minute(cutScenes().reduce((sum,s)=>sum+clipLength(s),0));
  $('sceneList').innerHTML = project.scenes.length ? project.scenes.map((s,i) => {
    const st = status(s);
    const chapter = i===0 || s.chapter!==project.scenes[i-1].chapter ? `<div class="story-chapter">${escapeHTML(s.chapter || window.StudioI18n.t("镜头计划"))}</div>` : '';
    return `${chapter}<button class="scene-item ${s.id===selected?'active':''}" data-scene="${s.id}" draggable="true" title="${window.StudioI18n.html("拖入 AI 对话框引用此分镜")}" aria-pressed="${s.id===selected}"><span class="scene-thumb">${s.media_id?`<img src="${mediaURL(s.media_id)}/thumb" alt="" loading="lazy">`:icon('film')}<span class="scene-index">${String(i+1).padStart(2,'0')}</span></span><span class="scene-info"><strong>${escapeHTML(s.title)}</strong><span class="scene-meta"><span>${window.StudioI18n.html("{0} 候选", [s.candidates?.length || 0])}</span><span class="state ${st.key}">${st.text}</span></span></span></button>`;
  }).join('') : `<div class="no-scenes">${window.StudioI18n.html("时间线还是空的。")}<br>${window.StudioI18n.html("添加第一镜，开始你的故事。")}</div>`;
  const cut = cutScenes();
  $('timeline').innerHTML = cut.map((s,i) => {
    const st = status(s);
    return `<button class="timeline-clip ${s.id===selected?'active':''}" data-scene="${s.id}" draggable="true" aria-label="${window.StudioI18n.html("分镜 {0}：{1}，{2}", [i+1, escapeHTML(s.title), st.text])}">${s.media_id?`<img src="${mediaURL(s.media_id)}/thumb" alt="" draggable="false">`:`<span class="clip-placeholder">${icon('film')}</span>`}<span class="clip-status">${st.text}</span><span class="clip-name"><strong>${String(i+1).padStart(2,'0')} ${escapeHTML(s.title)}</strong><span>${clipLength(s).toFixed(2)}s</span></span></button>`;
  }).join('');
  document.querySelectorAll('.timeline-clip').forEach((el,i)=>{el.style.width=`${clipLength(cut[i])*timelinePixels()}px`;});
  const queued = jobs.filter(j => j.status === 'queued').length;
  const running = jobs.find(j => j.status === 'running' && !j.generation_paused);
  $('queueSummary').textContent = running ? `${running.kind==='image'?window.StudioI18n.t("定帧生成中"):running.kind==='export'?window.StudioI18n.t("整片导出中"):running.kind==='speech'?window.StudioI18n.t("对白生成中"):window.StudioI18n.t("分镜生成中")}${queued?window.StudioI18n.t(" · {0} 项排队", [queued]):''}` : queued ? window.StudioI18n.t("{0} 项排队", [queued]) : window.StudioI18n.t("准备就绪");
}

function renderGenerationControls() {
  const active = jobs.filter(j => j.project_id === project.id && j.kind === 'generate' && ['running','queued'].includes(j.status));
  const remote = active.some(j => j.remote_task_id);
  const markup = `<span>${window.StudioI18n.html(generationPaused ? "视频生成已暂停" : "视频生成 · {0} 项",[active.length])}</span><button type="button" class="button small generation-control-action" data-project="${project.id}" data-control="${generationPaused?'resume':'pause'}" ${generationControlBusy?'disabled':''}>${window.StudioI18n.html(generationPaused?"继续生成":"暂停生成")}</button><button type="button" class="button small generation-control-action" data-project="${project.id}" data-control="cancel" ${generationControlBusy?'disabled':''}>${window.StudioI18n.html("取消全部生成")}</button>${generationPaused && remote ? `<small>${window.StudioI18n.html("平台任务可能继续执行或计费")}</small>`:''}`;
  for (const id of ['generationControls','timelineGenerationControls']) {
    const root = $(id);
    root.hidden = !active.length && !generationPaused;
    if (root.innerHTML !== markup) root.innerHTML = markup;
  }
}
function renderControls() {
  renderGenerationControls();
  const scene = current(), busy = !!scene && !!activeJob(scene.id);
  for (const id of ['sceneTitle','scenePrompt','sceneSeed','sceneSteps','deleteScene','deleteSelectedScene','trimStart','trimEnd','sceneMuted']) $(id).disabled = !scene || busy;
  $('duplicateScene').disabled = !scene;
  $('moveLeft').disabled = !scene || project.timeline_order.indexOf(scene?.id) <= 0;
  $('moveRight').disabled = !scene || project.timeline_order.indexOf(scene?.id)<0 || project.timeline_order.indexOf(scene?.id) === project.timeline_order.length - 1;
  $('promptCount').textContent = window.StudioI18n.t("{0} 字", [scene?.prompt.length || 0]);
  $('sourceDuration').textContent = window.StudioI18n.t("原片 {0} 秒", [Number(scene?.media?.duration || 5).toFixed(2)]);
  $('clipDuration').textContent = window.StudioI18n.t("{0} 秒", [scene ? clipLength(scene).toFixed(2) : 0]);
  const st = scene ? status(scene) : {text:window.StudioI18n.t("添加分镜，开始创作")};
  $('sceneStatus').textContent = st.text;
  $('generateScene').disabled = !scene || busy || !scene.prompt.trim();
  $('emptyGenerate').disabled = $('generateScene').disabled;
  $('generateScene').querySelector('span').textContent = busy && activeJob(scene.id).generation_paused ? window.StudioI18n.t("已暂停") : busy ? (activeJob(scene.id).status === 'queued'?window.StudioI18n.t("已加入队列"):window.StudioI18n.t("正在生成…")) : scene?.media_id?window.StudioI18n.t("生成新候选"):window.StudioI18n.t("生成此分镜");
  const hasWork = project.scenes.some(s => !activeJob(s.id) && status(s).key !== 'complete');
  $('generateAll').disabled = !hasWork;
  const exporting = jobs.some(j => j.project_id === project.id && j.kind === 'export' && ['queued','running'].includes(j.status));
  $('exportProject').disabled = !cutScenes().length || cutScenes().some(s => !s.media_id) || exporting;
  $('exportProject').innerHTML = `${icon('download')}${exporting?window.StudioI18n.t("正在导出…"):window.StudioI18n.t("导出整片")}`;
  $('playSequence').disabled = !cutScenes().some(s => s.media_id);
}

function render() {
  if (!project) return;
  const scene = current(), index = project.scenes.indexOf(scene);
  $('projectSelect').innerHTML = projects.map(p => `<option value="${p.id}" ${p.id===project.id?'selected':''}>${escapeHTML(p.name)}</option>`).join('');
  if (document.activeElement !== $('projectName')) $('projectName').value = project.name;
  renderLists(); renderControls();
  if (shownScene !== selected || agentLocked) {
    shownScene = selected;
    $('sceneTitle').value = scene?.title || '';
    $('scenePrompt').value = scene?.prompt || '';
    $('sceneSeed').value = scene?.seed || '';
    $('sceneSteps').value = scene?.steps || 20;
  }
  $('providerLabel').textContent=localVideo ? localVideo : provider==='moark_h3' ? 'Moark / MiniMax-H3' : provider==='demo'?window.StudioI18n.t("演示后端"):provider==='local'?window.StudioI18n.t("请选择本机模型"):window.StudioI18n.t("命令生成后端");
  $('providerBadge').textContent=localVideo ? window.StudioI18n.t("内置") : provider==='moark_h3' ? 'API' : provider==='demo'?'DEMO':'LOCAL';
  $('generationProvider').textContent=localVideo ? window.StudioI18n.t("本机直接推理 · ") + localVideo : provider==='moark_h3' ? window.StudioI18n.t("模力方舟 H3 · {0} 秒音视频", [remoteVideo?.duration_seconds || 5]) : provider==='demo'?window.StudioI18n.t("演示模式 · 测试画面，不调用 AI 模型"):provider==='local'?window.StudioI18n.t("请在模型配置中选择本机视频模型"):window.StudioI18n.t("命令后端 · 本机生成");
  for (const [id,key] of [['trimStart','trim_start'],['trimEnd','trim_end']]) if (document.activeElement!==$(id)) $(id).value=scene?.[key] ?? (key==='trim_end'?5:0);
  $('sceneMuted').checked=!!scene?.muted;
  $('player').muted=!!scene?.muted;
  $('previewTitle').textContent = scene?.title || window.StudioI18n.t("等待你的第一镜");
  $('shotBadge').textContent = index>=0?String(index+1).padStart(2,'0'):'—';
  $('stageLabel').textContent = index>=0?String(index+1).padStart(2,'0'):'—';
  $('player').hidden = !scene?.media_id;
  $('emptyPreview').hidden = !!scene?.media_id;
  if (scene?.media_id) {
    if (shownMedia !== scene.media_id) {
      shownMedia = scene.media_id;
      $('player').src = mediaURL(scene.media_id);
      $('player').poster = `${mediaURL(scene.media_id)}/thumb`;
      $('player').onloadedmetadata=()=>{
        if (current()?.id === scene.id && !window.StudioTimeline?.hasPendingSeek) $('player').currentTime=scene.trim_start || 0;
      };
      if (sequence) $('player').play().catch(() => {sequence=false;});
    }
  } else if (shownMedia) {
    shownMedia = null; $('player').pause(); $('player').removeAttribute('src'); $('player').load();
  }
  if ($('jobsDialog').open) renderJobs();
  if (agentLocked) lockWorkspaceControls();
  window.dispatchEvent(new CustomEvent('workspace-state', {detail:{projectId:project.id,selected,title:current()?.title||'',projectName:project.name,projectType:project.project_type||'video'}}));
}

function selectScene(sid, keepSequence = false) {
  if (!keepSequence) sequence = false;
  selected = sid; render();
}
function newScene(prompt = '', title = '') {
  return {id:crypto.randomUUID(),title:title || window.StudioI18n.t("分镜 {0}", [String(project.scenes.length+1).padStart(2,'0')]),prompt,seed:'',steps:20,media_id:null,media:null,trim_start:0,trim_end:5,muted:false};
}
function addScene() {
  if (project.scenes.length >= 100) return toast(window.StudioI18n.t("每个项目最多 100 个分镜"),true);
  const scene = newScene(); project.scenes.push(scene); project.timeline_order.push(scene.id); selected = scene.id;
  edit(); render(); $('scenePrompt').focus();
}
function moveScene(sid, target) {
  if (agentLocked) return;
  const order = project.timeline_order;
  const index = order.indexOf(sid);
  if (index<0 || target<0 || target>=order.length || index===target) return;
  const [id] = order.splice(index,1); order.splice(target,0,id);
  edit(); render();
}

async function refresh() {
  if (pollBusy || savePromise || uploading || !project || dragging || audioDragging || referenceDragging || window.StudioTimeline?.isScrubbing) return;
  pollBusy = true;
  try {
    const fresh = await api(`/api/state?project=${project.id}`);
    const oldJobs = new Map(jobs.map(j => [j.id,j.status]));
    for (const job of fresh.jobs) {
      if (oldJobs.has(job.id) && oldJobs.get(job.id) !== job.status) {
        if (job.status === 'complete') toast(job.kind==='image_edit'?window.StudioI18n.t("图像已生成"):job.kind==='image'?window.StudioI18n.t("定帧已生成，请在素材库检查并确认"):job.kind==='export'?window.StudioI18n.t("整片已导出，可在任务记录中下载。"):job.kind==='speech'?window.StudioI18n.t("对白生成完成"):window.StudioI18n.t("分镜生成完成"));
        if (job.status === 'failed') toast(window.StudioI18n.t("有任务失败，可在任务记录中查看详情。"),true);
      }
    }
    connected = true; accept(fresh);
    if (!dirty) $('saveState').textContent = window.StudioI18n.t("已保存到本机");
  } catch (err) {
    if (connected) toast(window.StudioI18n.t("工作台连接中断，正在尝试重新连接；输入暂时保留在页面。"),true);
    connected = false; $('saveState').textContent = window.StudioI18n.t("连接中断");
  } finally { pollBusy = false; }
}

async function generate(ids) {
  if(selectedVideoModel&&!selectedVideoModel.ready)throw Error(window.StudioI18n.t(selectedVideoModel.error||'请配置模型'));
  await persist();
  const result = await api(`/api/projects/${project.id}/generate`,{scene_ids:ids});
  toast(result.job_ids.length ? window.StudioI18n.t("已加入 {0} 个生成任务，后台会依次处理。", [result.job_ids.length]) : window.StudioI18n.t("所选分镜已在队列中。"));
  await refresh();
}
function renderJobs() {
  const visible = jobs.slice(0,50);
  $('jobsList').innerHTML = visible.length ? visible.map(j => {
    const scene = project.scenes.find(s => s.id === j.scene_id);
    const title = (j.project_id !== project.id ? (projects.find(p=>p.id===j.project_id)?.name || '') + ' · ' : '') + (j.kind === 'image_edit' ? window.StudioI18n.t("图像编辑") : j.kind === 'image' ? window.StudioI18n.t("镜头定帧") : j.kind === 'export' ? window.StudioI18n.t("整片导出") : j.kind === 'speech' ? (project.audio_clips?.find(c=>c.id===j.scene_id)?.title || window.StudioI18n.t("历史对白")) : scene?.title || window.StudioI18n.t("历史分镜"));
    const elapsed = j.started ? Math.floor(((j.finished || Date.now()/1000)-j.started)) : 0;
    return `<div class="job-row"><div class="job-main"><strong>${escapeHTML(title)}</strong><p><span class="state ${j.status}">${j.generation_paused && ['queued','running'].includes(j.status) && j.kind==='generate' ? window.StudioI18n.t("已暂停") : labels[j.status]}</span> · ${new Date(j.created*1000).toLocaleTimeString(window.StudioI18n.locale,{hour:'2-digit',minute:'2-digit'})}${j.started?` · ${minute(elapsed)}`:''}${j.remote_task_id?` · ${escapeHTML(j.remote_task_id)}`:''}${j.model?` · ${escapeHTML(j.model.name)} · ${escapeHTML(j.model.source)}`:''}</p>${j.error?`<details><summary>${window.StudioI18n.html("查看错误")}</summary><pre>${escapeHTML(j.error)}</pre></details>`:''}</div><div class="job-actions">${j.status==='failed'&&j.remote_task_id&&!['failure','failed','cancelled'].includes(j.remote_status)?`<button class="button resume-job" data-job="${j.id}" title="${window.StudioI18n.html("复用原任务，不重新提交生成")}">${window.StudioI18n.html("继续查询 / 下载")}</button>`:''}${j.kind==='generate' && ['queued','running'].includes(j.status)?`<button type="button" class="button generation-control-action" data-project="${j.project_id}" data-control="${j.generation_paused?'resume':'pause'}">${window.StudioI18n.html(j.generation_paused?"继续生成":"暂停生成")}</button>`:''}${j.status==='queued'?`<button class="button cancel-job" data-job="${j.id}">${window.StudioI18n.html("移除")}</button>`:''}${j.media_id&&j.kind!=='image'?`<a class="button" href="${j.kind==='image_edit'?'/api/projects/'+j.project_id+'/image-editor/files/'+j.media_id:j.kind==='speech'?'/audio/'+j.media_id:mediaURL(j.media_id)}?download=1">${window.StudioI18n.html("下载{0}", [j.kind==='export'?window.StudioI18n.t("整片"):''])}</a>`:''}<button class="button job-log" data-job="${j.id}">${window.StudioI18n.html("日志")}</button></div></div>`;
  }).join('') : `<div class="no-scenes">${window.StudioI18n.html("还没有任务。")}<br>${window.StudioI18n.html("生成的每个镜头都会记录在这里。")}</div>`;
}

$('sceneList').addEventListener('click', e => { const el=e.target.closest('[data-scene]'); if (el) selectScene(el.dataset.scene); });
$('timeline').addEventListener('click', e => { const el=e.target.closest('[data-scene]'); if (el) selectScene(el.dataset.scene); });
let dragging = null;
$('addScene').onclick = addScene; $('timelineAdd').onclick = addScene;
for (const [id,key] of [['sceneTitle','title'],['scenePrompt','prompt'],['sceneSeed','seed'],['sceneSteps','steps']]) {
  $(id).addEventListener('input', () => { const scene=current(); if (!scene || agentLocked || activeJob(scene.id)) return; scene[key] = key==='steps'?Number($(id).value):$(id).value; edit(); $('previewTitle').textContent=scene.title; });
}
$('projectName').addEventListener('input', () => { project.name=$('projectName').value; edit(); });
$('moveLeft').onclick = () => moveScene(selected,project.timeline_order.indexOf(selected)-1);
$('moveRight').onclick = () => moveScene(selected,project.timeline_order.indexOf(selected)+1);
$('duplicateScene').onclick = () => {
  const scene=current(); if (!scene) return;
  if (project.scenes.length>=100) return toast(window.StudioI18n.t("每个项目最多 100 个分镜"),true);
  const copy={...structuredClone(scene),id:crypto.randomUUID(),title:window.StudioI18n.t("{0} 副本", [scene.title.slice(0,90)]),media_id:null,media:null,candidates:[],trim_start:0,trim_end:5,muted:false};
  project.scenes.splice(project.scenes.indexOf(scene)+1,0,copy); project.timeline_order.push(copy.id); selected=copy.id; edit(); render();
};
$('deleteScene').onclick = () => {
  const scene=current(); if (!scene || agentLocked || activeJob(scene.id)) return;
  if (!confirm(window.StudioI18n.t("删除分镜「{0}」？已生成的视频仍可从任务记录下载。", [scene.title]))) return;
  const index=project.scenes.indexOf(scene); project.scenes.splice(index,1);project.timeline_order=project.timeline_order.filter(id=>id!==scene.id);
  selected=project.scenes[Math.min(index,project.scenes.length-1)]?.id || null; edit(); render();
};
$('deleteSelectedScene').onclick = () => $('deleteScene').click();
$('generateScene').onclick = action(() => generate([selected]));
$('emptyGenerate').onclick = $('generateScene').onclick;
$('generateAll').onclick = action(() => generate(project.scenes.filter(s=>!activeJob(s.id)&&status(s).key!=='complete').map(s=>s.id)));
$('exportProject').onclick = action(async () => {
  await persist(); await api(`/api/projects/${project.id}/export`,{}); toast(window.StudioI18n.t("开始导出，完成后可在任务记录下载。"));
  await refresh(); renderJobs(); $('jobsDialog').showModal();
});
$('playSequence').onclick = () => {
  const first=cutScenes().find(s=>s.media_id);
  if (!first) return;
  if (cutScenes().some(s=>!s.media_id)) toast(window.StudioI18n.t("顺序预览将跳过尚未生成的镜头。"));
  sequence=true; selectScene(first.id,true); $('player').currentTime=first.trim_start || 0; $('player').play().catch(err=>toast(err.message,true));
};
function advanceSequence() {
  if (!sequence) return;
  const cut=cutScenes(), index=cut.findIndex(s=>s.id===selected);
  const next=cut.slice(index+1).find(s=>s.media_id);
  if (next) selectScene(next.id,true); else {sequence=false;toast(window.StudioI18n.t("顺序预览结束"));}
}
$('player').addEventListener('ended', advanceSequence);
$('player').addEventListener('timeupdate',()=>{const s=current();if(!s||!s.media_id)return;if($('player').currentTime>=(s.trim_end??5)-0.025&&!$('player').paused){$('player').pause();if(sequence)advanceSequence();}});
$('player').addEventListener('play',()=>{const s=current();if(s&&($('player').currentTime>=(s.trim_end??5)-0.025||$('player').currentTime<(s.trim_start||0)))$('player').currentTime=s.trim_start||0;});
$('importScript').onclick = () => $('textDialog').showModal();
$('confirmImport').onclick = () => {
  const parts=$('scriptText').value.trim().split(/\r?\n\s*\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (!parts.length) return toast(window.StudioI18n.t("请先输入分镜文本"),true);
  if (project.scenes.length+parts.length>100) return toast(window.StudioI18n.t("每个项目最多 100 个分镜"),true);
  if (parts.some(p=>p.length>12000)) return toast(window.StudioI18n.t("每镜描述最多 12000 字"),true);
  const added=parts.map(text=>newScene(text,text.split(/[。\n]/)[0].slice(0,20)));
  project.scenes.push(...added);project.timeline_order.push(...added.map(s=>s.id));selected=added[0].id;edit();render();$('textDialog').close();$('scriptText').value='';toast(window.StudioI18n.t("已添加 {0} 个分镜", [parts.length]));
};
$('navJobs').onclick = () => {renderJobs();$('jobsDialog').showModal();};
$('navScenes').onclick = () => $('sceneList').scrollIntoView({block:'nearest'});
$('openHelp').onclick = () => $('helpDialog').showModal();
document.querySelectorAll('.close-dialog').forEach(button=>button.onclick=()=>button.closest('dialog').close());
$('jobsList').addEventListener('click',action(async e=>{
  const cancel=e.target.closest('.cancel-job'), log=e.target.closest('.job-log');
  const resume=e.target.closest('.resume-job');
  if (resume) {await api(`/api/jobs/${resume.dataset.job}/resume`,{});await refresh();renderJobs();}
  if (cancel) {await api(`/api/jobs/${cancel.dataset.job}/cancel`,{});await refresh();}
  if (log) {
    const data=await api(`/api/jobs/${log.dataset.job}/log`);
    let pre=log.closest('.job-row').querySelector('.live-log');
    if (!pre) {pre=document.createElement('pre');pre.className='live-log';log.closest('.job-row').querySelector('.job-main').append(pre);}
    pre.textContent=data.text;
  }
}));
$('newProject').onclick = () => window.StudioProjectHub?.newProject();
$('confirmNewProject').onclick = action(async()=>{
  const name=$('newProjectName').value.trim();if(!name)return toast(window.StudioI18n.t("请填写项目名称"),true);
  await persist();const data=await api('/api/projects',{name});
  dirty=false;selected=null;shownScene=null;accept(data,true);localStorage.setItem('story-project',project.id);$('nameDialog').close();
});
$('projectSelect').onchange = action(async()=>{
  const target=$('projectSelect').value;
  try {await window.StudioAgentBridge.openProject(target);}
  catch(err){$('projectSelect').value=project.id;throw err;}
});
window.addEventListener('language-change', () => { if(project){render();renderJobs();$('saveState').textContent=window.StudioI18n.t(dirty?'正在保存…':'已保存到本机');} });
window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
(async()=>{
  try {
    const saved=localStorage.getItem('story-project');
    let data;try{data=await api('/api/state'+(saved?`?project=${saved}`:''));}catch{data=await api('/api/state');}
    accept(data,true);setInterval(refresh,3000);
  } catch(err){toast(window.StudioI18n.t("无法连接工作台：{0}", [err.message]),true);$('saveState').textContent=window.StudioI18n.t("连接失败，请刷新");}
})();

for(const [id,key] of [['trimStart','trim_start'],['trimEnd','trim_end']]) {
  $(id).addEventListener('change',()=>{
    const s=current();if(!s||activeJob(s.id))return;
    const number=Math.round(Number($(id).value)*24)/24;
    const start=key==='trim_start'?number:s.trim_start;
    const end=key==='trim_end'?number:s.trim_end;
    if(!Number.isFinite(number)||start<0||end<=start||end>(s.media?.duration||5)+0.001){$(id).value=s[key];return toast(window.StudioI18n.t("裁切区间需要在原片时长内，出点必须大于入点"),true);}
    s[key]=number;edit();render();$('player').currentTime=start;
  });
}
$('sceneMuted').onchange=()=>{const s=current();if(s){s.muted=$('sceneMuted').checked;$('player').muted=s.muted;edit();}};
$('uploadVideo').onclick=()=>$('uploadInput').click();
$('uploadInput').onchange=action(async()=>{
  const file=$('uploadInput').files[0];if(!file)return;
  if(file.size>1024**3)return toast(window.StudioI18n.t("导入视频不能超过 1GB"),true);
  uploading=true;$('uploadVideo').disabled=true;
  try {
    await persist();toast(window.StudioI18n.t("正在导入并转换视频，请稍候…"));
    const response=await fetch(`/api/projects/${project.id}/upload`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name),'X-Project-Revision':String(project.revision)},body:file});
    const data=await response.json();if(!response.ok)throw new Error(window.StudioI18n.t(data.error || "")||window.StudioI18n.t("导入失败"));
    if(dirty){toast(window.StudioI18n.t("导入完成，正在合并编辑内容"));const remote=data.project.scenes.at(-1);project.scenes.push(remote);project.timeline_order.push(remote.id);project.revision=data.project.revision;lastServer=structuredClone(data.project);selected=remote.id;edit();render();}
    else {selected=data.project.scenes.at(-1).id;accept(data,true);}
    toast(window.StudioI18n.t("视频已导入，可设置裁切和静音。"));
  } finally {uploading=false;$('uploadVideo').disabled=false;$('uploadInput').value='';}
});

function lockWorkspaceControls() {
  // Block manual writes during an AI turn, while leaving preview, navigation and model settings usable.
  for(const selector of ['.inspector input','.inspector textarea','.inspector select','#generateDialogue','#deleteDialogue','#uploadVoice','#addDialogue','.shot-tools button','#projectName','#deleteSelectedScene','#addScene','#timelineAdd','#importScript','#uploadVideo','#generateScene','#emptyGenerate','#generateAll','#exportProject']) {
    document.querySelectorAll(selector).forEach(node=>{if(!agentDisabledControls.has(node))agentDisabledControls.set(node,node.disabled);node.disabled=true;});
  }
  document.querySelectorAll('.timeline-clip').forEach(node=>node.draggable=false);
}
let projectTransition=Promise.resolve();
function transitionProject(action){const pending=projectTransition.catch(()=>{}).then(action);projectTransition=pending;return pending;}
window.StudioAgentBridge={
  projects:()=>structuredClone(projects),
  openProject(identity){return transitionProject(async()=>{
    await window.StudioImageEditor?.flush();await persist();
    const data=await api(`/api/state?project=${identity}`);
    dirty=false;selected=null;shownScene=null;sequence=false;accept(data,true);
    try{localStorage.setItem('story-project',project.id);}catch{}
    if(project.project_type==='image')window.StudioWorkspaceLayout.showImage();else window.StudioWorkspaceLayout.openWorkspace('edit');
    window.dispatchEvent(new CustomEvent('project-opened',{detail:{projectId:project.id}}));
  });},
  createProject(values){return transitionProject(async()=>{
    await window.StudioImageEditor?.flush();await persist();
    const data=await api('/api/projects',values);
    dirty=false;selected=null;shownScene=null;sequence=false;accept(data,true);
    try{localStorage.setItem('story-project',project.id);}catch{}
    if(project.project_type==='image')window.StudioWorkspaceLayout.showImage();else window.StudioWorkspaceLayout.openWorkspace('edit');
    window.dispatchEvent(new CustomEvent('project-opened',{detail:{projectId:project.id}}));
    return project;
  });},
  isLocked(){return agentLocked;},
  selectScene(id){if(project?.scenes.some(s=>s.id===id))selectScene(id);},
  editStory(patch){if(agentLocked)return;project.story={...project.story,...patch};edit();},
  editShot(id,patch){if(agentLocked)return;const shot=project.scenes.find(s=>s.id===id);if(!shot)return;Object.assign(shot,patch);edit();},
  async includeShot(id,include){if(agentLocked)throw Error(window.StudioI18n.t("AI 正在处理"));if(include&&!project.timeline_order.includes(id))project.timeline_order.push(id);else if(!include)project.timeline_order=project.timeline_order.filter(s=>s!==id);edit();render();await persist();},
  async generateCandidate(sceneId){if(agentLocked)throw Error(window.StudioI18n.t("AI 正在处理，请稍后生成"));await generate([sceneId]);},
  referenceDrag(value){referenceDragging=value;},
  referenceContext(){return {projectId:project?.id,selected,project,image:project?.project_type==='image'?window.StudioImageEditor?.context():null,generatorCapabilities,videoModels,
    videoBackend:selectedVideoModel || {id:provider,name:localVideo || (provider==='moark_h3'?'MiniMax-H3':provider==='demo'?window.StudioI18n.t("演示"):provider),duration:remoteVideo?.duration_seconds || 5,paid:provider==='moark_h3'}};},
  async prepare(){if(uploading)throw Error(window.StudioI18n.t("请等待素材导入完成"));await persist();if(!project)throw Error(window.StudioI18n.t("项目尚未加载"));return {project_id:project.id,revision:project.revision,selected_scene:project.project_type==='image'?null:selected,...(project.project_type==='image'?await window.StudioImageEditor.prepare(project.id):{})};},
  lock(value){agentLocked=value;window.StudioImageEditor?.lock(value);if(value){lockWorkspaceControls();}else{for(const [node,disabled] of agentDisabledControls)node.disabled=disabled;agentDisabledControls.clear();render();}},
  async sync(identity,preview){if(project?.id!==identity)return;if(dirty)throw Error(window.StudioI18n.t("本地有未保存的编辑，请保存后再同步 AI 操作"));const data=await api(`/api/state?project=${identity}`);shownScene=null;accept(data,true);if(project?.project_type==='image')await window.StudioImageEditor.sync(identity);if(preview)selectScene(preview);},
};

document.addEventListener('click',action(async event => {
  const button = event.target.closest('.generation-control-action');
  if (!button || generationControlBusy) return;
  generationControlBusy = true;
  renderGenerationControls();
  try {
    const result = await api(`/api/projects/${button.dataset.project}/generation/${button.dataset.control}`,{});
    if (result.project.id === project.id) accept(result);
    else await refresh();
  } finally {generationControlBusy = false;renderGenerationControls();if ($('jobsDialog').open) renderJobs();}
}));
