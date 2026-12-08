"use strict";

/** Model lifecycle UI. Provider credentials and inference execution stay in services. */
(() => {
  const el = id => document.getElementById(id);
  const t = (...args) => window.StudioI18n.t(...args);
  const esc = escapeHTML;
  const bridge = window.StudioAgentBridge;
  const downloadRates=new Map();
  let data, tab = 'installed', kind = 'all', timer, busy = false, editing = null;
  const bytes = value => value ? `${(value / 1024 ** 3).toFixed(2)} GB` : '—';
  const modelName = model => `${model.name} · ${t(model.source === 'api' ? 'API' : model.source === 'startup' ? '启动配置' : '本机')}`;
  const capability = cap => t(({text_to_video:'文本生成视频',first_frame:'首帧生成',generated_audio:'生成原声',text_to_image:'文本生成图片',image_edit:'整图编辑',image_layers:'图像分层',text:'文本',tools:'工具调用',reference_voice:'参考音色'})[cap]||cap);
  const sourceLabel = model => model.source==='api'?'API':model.source==='modelscope'?'ModelScope':t(model.source==='startup'?'启动配置':'本机');
  function cardHeader(model, installed=false) {
    return `<header class="model-card-header">${installed?`<button class="model-card-title" data-model-detail="${esc(model.id)}" title="${esc(model.name)}">${esc(model.name)}</button>`:`<strong title="${esc(model.name)}">${esc(model.name)}</strong>`}<span class="model-card-source">${esc(sourceLabel(model))}</span></header>`;
  }
  function cardTags(model) {
    const caps=(model.capabilities||[]).slice(0,2);
    const variant=model.variant||model.engine||'';
    return `<div class="model-card-tags">${caps.map(cap=>`<span>${esc(capability(cap))}</span>`).join('')}${variant&&variant.toLowerCase()!==model.name.toLowerCase()?`<span class="model-card-variant">${esc(variant)}</span>`:''}${model.size?`<span class="model-card-variant">${bytes(model.size)}</span>`:''}</div>`;
  }
  function cardProvider(model) {
    const provider=model.provider||(model.source==='modelscope'?'ModelScope':model.source==='startup'?t('启动配置'):t('本机'));
    return `<span class="model-card-provider">${model.provider==='Moark'?'<svg aria-hidden="true"><use href="/provider-icons.svg#moark"/></svg>':''}${esc(provider)}</span>`;
  }
  function discoveryCard(model) {
    return `<article class="model-library-row model-card">${cardHeader(model)}${cardTags(model)}<footer class="model-card-footer">${cardProvider(model)}<div class="model-library-buttons">${model.source==='api'?`<span class="model-card-note">${t('平台计费')}</span><button class="button small" data-model-config-api="api:${esc(model.id)}">${t('配置')}</button>`:`<a class="text-link" href="${esc(model.homepage)}" target="_blank" rel="noreferrer" title="ModelScope">↗</a><a class="text-link" href="${esc(model.license_url)}" target="_blank" rel="noreferrer">${t('许可')}</a><button class="button small" data-model-import="${model.engine}">${t('导入已有权重')}</button><button class="button small primary" data-model-download="${model.id}">${t('下载模型')}</button>`}</div></footer></article>`;
  }
  function installedCard(model) {
    const current=data.selection.id===model.id;
    const status=t(model.ready?(model.source==='api'?'已配置':'已就绪'):(model.source==='api'?'未配置':'未就绪'));
    return `<article class="model-library-row model-card ${current?'current-model':''}">${cardHeader(model,true)}${cardTags(model)}<div class="model-library-status"><span class="${model.ready?'model-ready':'model-missing'}">${status}</span>${current?`<small>${t('当前项目')}</small>`:''}${data.workspace_default===model.id?`<small>${t('工作区默认')}</small>`:''}</div><footer class="model-card-footer">${cardProvider(model)}<div class="model-library-buttons">${model.source==='api'?`<button class="button small" data-model-config-api="${esc(model.id)}">${t('配置')}</button>`:''}${model.kind==='image'&&model.source==='api'?`<button class="button small" data-model-use-image="${esc(model.id)}" ${!model.ready?'disabled':''}>${t('使用')}</button>`:model.kind==='video'?`<button class="button small" data-model-use="${esc(model.id)}" ${!model.ready?'disabled':''}>${t('使用')}</button>`:''}</div></footer></article>`;
  }
  const runStatus = value => t(({starting:'启动中',running:'运行中 / 等待资源',stopping:'正在停止',complete:'已完成',failed:'失败',cancelled:'已停止',queued:'排队中',downloading:'下载中',verifying:'校验中',paused:'已暂停'})[value] || value);

  async function perform(action) {
    if (busy) return;
    busy = true;
    el('modelLibraryError').textContent = '';
    el('modelLibraryWorkspace').setAttribute('aria-busy','true');
    try { await action(); }
    catch (error) { el('modelLibraryError').textContent = error.message;if(el('modelLibraryWorkspace').hidden)toast(error.message,true); }
    finally { busy = false;el('videoModelSelect').disabled=bridge.isLocked();el('modelLibraryWorkspace').setAttribute('aria-busy','false'); }
  }
  async function load() {
    const context = bridge.referenceContext();
    if(!context.projectId)return;
    data = await api('/api/model-library?project=' + context.projectId);
    for(const item of data.downloads){const previous=downloadRates.get(item.id);const now=performance.now();downloadRates.set(item.id,{bytes:item.completed,time:now,rate:previous?Math.max(0,(item.completed-previous.bytes)/((now-previous.time)/1000)):0});}
    paint();
  }
  async function sync() {
    await bridge.sync(bridge.referenceContext().projectId);
    window.dispatchEvent(new Event('local-models-changed'));
    await load();
  }
  async function open(next = 'installed') {
    await bridge.prepare();
    kind=bridge.referenceContext().project?.project_type==='image'?'image':'all';
    tab = next;
    editing = null;
    await load();
    window.StudioWorkspaceLayout.showModels();
    clearInterval(timer);
    timer = setInterval(() => { if (!busy && !editing) load().catch(error => { el('modelLibraryError').textContent = error.message; }); }, 2500);
  }
  function paint() {
    for (const button of el('modelLibraryTabs').querySelectorAll('[data-model-tab]')) {
      button.classList.toggle('selected',button.dataset.modelTab===tab);
      button.setAttribute('aria-pressed',String(button.dataset.modelTab===tab));
    }
    el('modelLibraryFilter').value = kind;
    el('modelLibraryList').hidden = !!editing;
    el('modelInstallEditor').hidden = !editing;
    if (editing) return;
    el('modelInstallEditor').replaceChildren();
    const target = el('modelLibraryList');
    target.classList.toggle('model-card-grid',tab!=='downloads');
    if (tab === 'discover') {
      target.innerHTML = data.catalog.filter(model=>kind==='all'||model.kind===kind).map(discoveryCard).join('') || empty();
      return;
    }
    if (tab === 'running') {
      const active = data.runs.filter(run=>['starting','running','stopping'].includes(run.status)&&(kind==='all'||kind===run.kind));
      target.innerHTML = active.map(run=>`<article class="model-library-row"><div><strong>${esc(data.models.find(model=>model.local_id===run.model_id)?.name||run.model_id)}</strong><small>${runStatus(run.status)} · ${t(run.operation==='check'?'环境检查':'直接推理')}</small></div><span>${t('任务结束后释放')}</span><div class="model-library-buttons"><button class="button small" data-model-log="${run.id}">${t('日志')}</button><button class="button small" data-model-stop="${run.id}" ${run.status==='stopping'?'disabled':''}>${t('停止并释放')}</button></div></article>`).join('') || `<p class="model-library-empty">${t('没有运行中的本机模型')}</p>`;
      return;
    }
    if (tab === 'downloads') {
      target.innerHTML = data.downloads.map(download=>`<article class="model-download"><header><strong>${esc(data.catalog.find(model=>model.id===download.catalog_id)?.name||download.catalog_id)}</strong><span>${runStatus(download.status)}</span></header><progress max="${download.total||1}" value="${download.completed}"></progress><p>${bytes(download.completed)} / ${bytes(download.total)}${download.status==='downloading'?' · '+((downloadRates.get(download.id)?.rate||0)/1024**2).toFixed(1)+' MB/s':''}</p>${download.components.map(component=>`<div class="model-download-component"><span>${esc(component.target)}</span><small>${component.verified?'✓':bytes(component.completed)+' / '+bytes(component.size)}</small></div>`).join('')}${download.error?`<p class="model-library-failure">${esc(t(download.error))}</p>`:''}<div class="model-library-buttons">${['paused','failed'].includes(download.status)?`<button class="button small" data-download-action="resume" data-download-id="${download.id}">${t('继续下载')}</button>`:''}${['queued','downloading','verifying'].includes(download.status)?`<button class="button small" data-download-action="pause" data-download-id="${download.id}">${t('暂停')}</button>`:''}${!['complete','cancelled'].includes(download.status)?`<button class="button small" data-download-action="cancel" data-download-id="${download.id}">${t('取消下载')}</button>`:''}</div></article>`).join('') || `<p class="model-library-empty">${t('没有下载任务')}</p>`;
      return;
    }
    target.innerHTML = data.models.filter(model=>kind==='all'||model.kind===kind).map(installedCard).join('') || empty();
  }
  const empty = () => `<p class="model-library-empty">${t('没有匹配的模型')}</p>`;

  function detail(identity) {
    const model = data.models.find(model=>model.id===identity);
    if (!model) return;
    editing = {type:'detail',model};
    paint();
    el('modelInstallEditor').innerHTML = `<button class="text-link" data-model-back>← ${t('返回列表')}</button><h3>${esc(modelName(model))}</h3><p>${esc(t(model.message||''))}</p><dl class="model-library-facts"><dt>${t('模型编号')}</dt><dd>${esc(model.id)}</dd><dt>${t('版本 / 精度')}</dt><dd>${esc(model.variant||model.engine||'—')}</dd>${model.model_path?`<dt>${t('权重目录')}</dt><dd>${esc(model.model_path)}</dd>`:''}<dt>${t('能力')}</dt><dd>${model.capabilities.map(cap=>esc(capability(cap))).join(' · ')}</dd></dl>${model.components?.length?`<div class="model-components">${model.components.map(c=>`<div><span>${c.exists?'✓':'○'} ${esc(c.path)}</span><small>${bytes(c.size)}</small></div>`).join('')}</div>`:''}${model.options?`<pre class="model-library-options">${esc(JSON.stringify(model.options,null,2))}</pre>`:''}${model.check?`<p>${t('环境检查')} · ${runStatus(model.check.status)} ${esc(model.check.error||'')}</p>`:''}<div class="model-library-buttons">${model.kind==='image'&&model.ready?`<button class="button primary" data-model-use-image="${esc(model.id)}">${t('使用')}</button>`:''}${model.source==='api'?`<button class="button" data-model-config-api="${esc(model.id)}">${t('配置')}</button>`:''}${model.source==='local'?`<button class="button" data-model-check="${esc(model.local_id)}" ${!model.ready?'disabled':''}>${t('检查环境')}</button>${model.kind==='video'?`<button class="button" data-model-edit="${esc(model.id)}">${t(model.editable?'编辑配置':'另存配置')}</button>`:''}${model.editable?`<button class="button danger" data-model-remove="${esc(model.local_id)}">${t('解除登记')}</button>`:''}`:''}${model.kind==='video'&&model.ready?`<button class="button" data-model-default="${esc(model.id)}">${t('设为工作区默认')}</button><button class="button primary" data-model-use="${esc(model.id)}">${t('用于当前项目')}</button>`:''}</div>`;
  }
  function edit(model = null, engine = 'minimax_h3', download = null) {
    editing = {type:'form',model,download};
    paint();
    const templates = data.models.filter(m=>m.source==='local'&&!m.editable&&m.kind==='video'&&m.engine===(model?.engine||engine));
    const options = model?.options || templates[0]?.options || (engine==='minimax_h3'?{width:864,height:480,offload:true,reserve_vram_gb:3.5,async_offload:2,fast_disk:false}:{});
    el('modelInstallEditor').innerHTML = `<button class="text-link" type="button" data-model-back>← ${t('返回列表')}</button><h3>${t(download?'下载模型':model?'模型配置':'导入已有权重')}</h3>${download?`<p class="field-hint">${t('下载约 32 GB 权重；不安装推理依赖。')}</p>`:''}<form id="modelInstallForm"><div class="field"><label>${t('名称')}<input name="name" maxlength="100" value="${esc(model?.name||(engine==='minimax_h3'?'MiniMax H3 · NVFP4':'Wan'))}"></label></div><div class="field"><label>${t('推理环境')}<select name="template_id">${templates.map(m=>`<option value="${esc(m.local_id)}" ${(model?.editable?model.template_id:model?.local_id)===m.local_id?'selected':''}>${esc(m.name)}</option>`).join('')}${!templates.length?`<option value="">${t('尚无已配置的推理环境')}</option>`:''}</select></label></div>${download?'':`<div class="field"><label>${t('权重目录')}<input name="model_path" value="${esc(model?.model_path||'')}" placeholder="/path/to/models" required ${model?.managed?'readonly':''}></label></div>${(model?.engine||engine)==='minimax_h3'?`<div class="model-engine-fields">${[['width','宽度',64,2048,32,864],['height','高度',64,2048,32,480],['reserve_vram_gb','预留显存（GB）',1,32,.5,3.5],['async_offload','传输流',1,4,1,2]].map(([key,label,min,max,step,defaultValue])=>`<label>${t(label)}<input type="number" data-engine-option="${key}" min="${min}" max="${max}" step="${step}" value="${options[key]??defaultValue}"></label>`).join('')}<label class="mute-label"><input type="checkbox" data-engine-option="fast_disk" ${options.fast_disk?'checked':''}>${t('快速磁盘')}</label><span class="field-hint">CPU / Disk offload</span></div>`:`<div class="field"><label>${t('推理选项')}<textarea name="options" rows="8" spellcheck="false">${esc(JSON.stringify(options,null,2))}</textarea></label></div>`}`}<p class="field-hint">${t('推理环境由管理员清单提供；导入不会执行模型代码。')}</p><div class="model-library-buttons"><button class="button primary" type="submit" ${!templates.length?'disabled':''}>${t(download?'开始下载':'保存')}</button></div></form>`;
    el('modelInstallForm').querySelector('[name=template_id]').onchange=event=>{
      const template=data.models.find(m=>m.local_id===event.target.value);
      if(template&&!model&&!download){const raw=el('modelInstallForm').querySelector('[name=options]');if(raw)raw.value=JSON.stringify(template.options,null,2);else el('modelInstallForm').querySelectorAll('[data-engine-option]').forEach(input=>{const value=template.options[input.dataset.engineOption];if(value!==undefined){if(input.type==='checkbox')input.checked=value;else input.value=value;}});}
    };
    el('modelInstallForm').onsubmit = event => {
      event.preventDefault();
      perform(async()=>{
        const form = new FormData(el('modelInstallForm'));
        if (download) {
          await api('/api/model-library/download',{catalog_id:download,template_id:form.get('template_id')});
          editing=null;tab='downloads';await load();
        } else {
          const body={name:form.get('name'),template_id:form.get('template_id'),engine:model?.engine||engine,model_path:form.get('model_path'),options:form.has('options')?JSON.parse(form.get('options')):{offload:true,...Object.fromEntries([...el('modelInstallForm').querySelectorAll('[data-engine-option]')].map(input=>[input.dataset.engineOption,input.type==='checkbox'?input.checked:Number(input.value)]))}};
          if (model?.editable) Object.assign(body,{id:model.local_id,updated:model.updated});
          await api('/api/model-library/install',body);
          editing=null;tab='installed';await sync();
        }
      });
    };
  }
  async function apiEditor() {
    const config=await api('/api/video-api');
    editing={type:'api'};paint();
    el('modelInstallEditor').innerHTML=`<button type="button" class="text-link" data-model-back>← ${t('返回列表')}</button><h3>MiniMax H3 · Moark API</h3><form id="libraryApiForm" class="model-api-form"><div class="field"><label>API Key <span>${t(config.has_api_key?'已保存 · 留空保留':'未配置')}</span><input name="api_key" type="password" autocomplete="new-password" maxlength="8192"></label></div><label class="mute-label"><input type="checkbox" name="clear_api_key">${t('清除已保存密钥')}</label><div class="model-engine-fields"><label>${t('视频时长（秒）')}<select name="duration_seconds">${[5,6].map(n=>`<option value="${n}" ${config.duration_seconds===n?'selected':''}>${n}</option>`).join('')}</select></label><label>${t('宽高比')}<select name="aspect_ratio">${['16:9','9:16','1:1'].map(r=>`<option ${config.aspect_ratio===r?'selected':''}>${r}</option>`).join('')}</select></label></div><p class="field-hint">${t('平台计费')}</p><button class="button primary" type="submit">${t('保存')}</button></form>`;
    el('libraryApiForm').onsubmit=event=>{
      event.preventDefault();
      perform(async()=>{
        const form=new FormData(el('libraryApiForm'));
        await api('/api/video-api',{configure_only:true,updated:config.updated,api_key:form.get('api_key').trim(),clear_api_key:form.has('clear_api_key'),duration_seconds:Number(form.get('duration_seconds')),aspect_ratio:form.get('aspect_ratio')},'PUT');
        editing=null;tab='installed';await sync();
      });
    };
  }
  async function imageApiEditor() {
    const config=await api('/api/image-editor/moark');
    editing={type:'image-api'};paint();
    el('modelInstallEditor').innerHTML=`<button type="button" class="text-link" data-model-back>← ${t('返回列表')}</button><h3>${t('图像 API · Moark')}</h3><p>z-image-turbo · qwen-image-edit · qwen-image-layered</p><form id="libraryImageApiForm" class="model-api-form"><div class="field"><label>API Key <span>${t(config.has_api_key?'已保存 · 留空保留':'未配置')}</span><input name="api_key" type="password" autocomplete="new-password" maxlength="8192"></label></div><label class="mute-label"><input type="checkbox" name="clear_api_key">${t('清除已保存密钥')}</label><p class="field-hint">${t('平台计费')}</p><button class="button primary" type="submit">${t('保存')}</button></form>`;
    el('libraryImageApiForm').onsubmit=event=>{
      event.preventDefault();perform(async()=>{
        const form=new FormData(el('libraryImageApiForm'));
        await api('/api/image-editor/moark',{updated:config.updated,api_key:form.get('api_key').trim(),clear_api_key:form.has('clear_api_key')},'PUT');
        window.dispatchEvent(new Event('model-providers-changed'));
        editing=null;tab='installed';await load();
      });
    };
  }
  async function chooseImage(identity) {
    const model=data.models.find(m=>m.id===identity);
    if(bridge.isLocked())throw Error(t('请等待 AI 完成后切换模型'));
    if(bridge.referenceContext().project?.project_type!=='image')throw Error(t('请在图像项目中使用此模型'));
    await window.StudioImageEditor.selectModel(model.provider_id,model.model_alias);
    window.StudioWorkspaceLayout.returnToWorkspace();
  }
  async function choose(identity, workspaceDefault=false) {
    if(bridge.isLocked())throw Error(t('请等待 AI 完成后切换模型'));
    const context=await bridge.prepare();
    await api(`/api/projects/${context.project_id}/video-model`,{revision:context.revision,model_id:identity,workspace_default:workspaceDefault},'PUT');
    editing=null;await sync();
  }
  el('modelLibraryWorkspace').onclick = event => {
    const button=event.target.closest('button');
    if(!button||busy)return;
    if(button.dataset.modelTab){tab=button.dataset.modelTab;editing=null;paint();return;}
    if(button.hasAttribute('data-model-back')){editing=null;paint();return;}
    if(button.dataset.modelDetail){detail(button.dataset.modelDetail);return;}
    if(button.dataset.modelImport){edit(null,button.dataset.modelImport);return;}
    if(button.dataset.modelEdit){edit(data.models.find(m=>m.id===button.dataset.modelEdit));return;}
    if(button.dataset.modelDownload){edit(null,'minimax_h3',button.dataset.modelDownload);return;}
    if(button.hasAttribute('data-model-config-api')){perform(()=>button.dataset.modelConfigApi.startsWith('api:moark-')&&button.dataset.modelConfigApi!=='api:moark-h3'?imageApiEditor(button.dataset.modelConfigApi):apiEditor());return;}
    if(button.dataset.modelUseImage){perform(()=>chooseImage(button.dataset.modelUseImage));return;}
    if(button.dataset.modelUse||button.dataset.modelDefault){perform(()=>choose(button.dataset.modelUse||button.dataset.modelDefault,!!button.dataset.modelDefault));return;}
    if(button.dataset.modelCheck){perform(async()=>{await api('/api/local-models/check',{model_id:button.dataset.modelCheck});editing=null;tab='running';await load();});return;}
    if(button.dataset.modelRemove){if(confirm(t('解除登记后保留权重文件，已有素材不受影响。'))){perform(async()=>{await api('/api/model-library/installations/'+button.dataset.modelRemove,{},'DELETE');editing=null;await sync();});}return;}
    if(button.dataset.modelStop){perform(async()=>{await api('/api/local-models/runs/'+button.dataset.modelStop+'/stop',{});await load();});return;}
    if(button.dataset.modelLog){perform(async()=>{const log=await api('/api/local-models/runs/'+button.dataset.modelLog+'/log');el('modelLibraryLog').textContent=log.text;el('modelLibraryLog').hidden=false;});return;}
    if(button.dataset.downloadAction){perform(async()=>{await api(`/api/model-library/downloads/${button.dataset.downloadId}/${button.dataset.downloadAction}`,{});await load();});}
  };
  el('modelLibraryFilter').onchange=event=>{kind=event.target.value;editing=null;paint();};
  el('modelLibraryBack').onclick=()=>window.StudioWorkspaceLayout.returnToWorkspace();
  el('navModels').onclick=()=>perform(()=>open());
  el('headerVideoModels').onclick=()=>perform(()=>open());
  el('manageVideoModels').onclick=()=>perform(()=>open());
  el('videoModelSelect').onchange=event=>perform(()=>choose(event.target.value));
  let currentProject;
  window.addEventListener('workspace-state',()=>{
    const projectIdentity=bridge.referenceContext().projectId;
    if(currentProject!==projectIdentity){currentProject=projectIdentity;data=null;editing=null;if(!el('modelLibraryWorkspace').hidden)load().catch(error=>{el('modelLibraryError').textContent=error.message;});}
    const context=bridge.referenceContext(), values=context.videoModels||[], select=el('videoModelSelect');
    const identity=context.videoBackend?.id;
    const markup=values.map(model=>`<option value="${esc(model.id)}" ${!model.ready?'disabled':''}>${esc(modelName(model))}${!model.ready?' · '+t('未就绪'):''}</option>`).join('');
    if(select.innerHTML!==markup)select.innerHTML=markup;
    select.value=identity||'';select.disabled=bridge.isLocked()||busy;
  });
  window.addEventListener('local-models-changed',()=>{if(!el('modelLibraryWorkspace').hidden&&!busy){editing=null;load().catch(error=>{el('modelLibraryError').textContent=error.message;});}});
  window.addEventListener('workspace-layout',event=>{
    clearInterval(timer);
    if(event.detail.page==='models'){
      if(!data)load().catch(error=>{el('modelLibraryError').textContent=error.message;});
      timer=setInterval(()=>{if(!busy&&!editing)load().catch(error=>{el('modelLibraryError').textContent=error.message;});},2500);
    } else {editing=null;el('modelInstallEditor').querySelectorAll('input[type=password]').forEach(input=>input.value='');}
  });
  window.addEventListener('language-change',()=>{if(data&&!editing)paint();});
})();
