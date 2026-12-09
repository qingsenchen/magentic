'use strict';
(() => {
  const el = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let data = null, selected = null, changed = false, bindingsChanged = false, busy = false, section = "providers", loading = null;
  const report = (message, error = false) => {
    const result=el('providerEditorDialog').open?el('providerTestResult'):el(section==='bindings'?'bindingSaveStatus':'settingsStatus');
    result.textContent=message;result.classList.toggle('error',error);
    result.setAttribute('role',error?'alert':'status');
    if(error){result.scrollIntoView({block:'nearest'});result.focus({preventScroll:true});}
  };
  const notify = message => {el('providerDirty').textContent=message;};
  async function request(path, body, method='POST') {
    const response=await fetch(path,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const value=await response.json();if(!response.ok)throw Error(window.StudioI18n.t(value.error || "") || window.StudioI18n.t("请求失败"));return value;
  }
  const current = () => data?.providers.find(p=>p.id===selected);
  const icon = preset => `<svg class="provider-icon" aria-hidden="true"><use href="/provider-icons.svg#${data.presets.some(p=>p.id===preset)?preset:'custom'}"></use></svg>`;
  function orderedProviders() {
    const rank = id => {const index=data.presets.findIndex(p=>p.id===id);return index<0?data.presets.length:index;};
    return data.providers.sort((a,b)=>rank(a.preset)-rank(b.preset)||a.name.localeCompare(b.name,window.StudioI18n.locale));
  }
  function mark() {changed=true;notify(window.StudioI18n.t("有未保存的修改"));report('');}
  function lock(value) {
    busy=value;
    for(const root of [el('settingsWorkspace'),el('providerEditorDialog')])root.querySelectorAll('button,input,select').forEach(node=>node.disabled=value);
    if(!value){el('deleteProvider').disabled=!selected;el('testProvider').disabled=!selected||!current()?.models.some(m=>m.kind!=='image');el('discoverModels').disabled=!selected;el('startModelChat').disabled=!(data?.settings.default||data?.settings.roles.planner);el('duplicateProvider').disabled=!selected;}
  }
  function options(placeholder) {
    let result=`<option value="">${placeholder}</option>`;
    for(const provider of orderedProviders().filter(p=>p.enabled)) for(const model of provider.models.filter(m=>m.kind!=='image')) {
      const value=provider.id+':'+model.alias;
      result+=`<option value="${esc(value)}">${esc(provider.name)} / ${esc(model.alias)} · ${esc(model.model_name)}</option>`;
    }
    return result;
  }
  const encodeChoice = choice => choice?choice.provider_id+':'+choice.model_alias:'';
  const decodeChoice = value => {if(!value)return null;const i=value.indexOf(':');return {provider_id:value.slice(0,i),model_alias:value.slice(i+1)};};
  function renderBindings() {
    el('defaultAgentModel').innerHTML=options(window.StudioI18n.t("尚未选择默认模型"));el('defaultAgentModel').value=encodeChoice(data.settings.default);
    el('agentRoleBindings').innerHTML=data.roles.map(role=>`<div class="field"><label for="role-${role.id}">${esc(window.StudioI18n.t(role.name))}<span>${esc(window.StudioI18n.t(role.description))}</span></label><select id="role-${role.id}">${options(window.StudioI18n.t("使用默认模型"))}</select></div>`).join('');
    for(const role of data.roles)el('role-'+role.id).value=encodeChoice(data.settings.roles[role.id]);
  }
  function list() {
    const query=el('providerSearch').value.trim().toLowerCase();
    const providers=orderedProviders().filter(p=>[p.name,p.base_url,...p.models.map(m=>m.model_name)].join(' ').toLowerCase().includes(query));
    el('providerList').innerHTML=providers.length?providers.map(p=>`<article class="provider-directory-row"><button type="button" class="provider-summary" data-provider="${p.id}">${icon(p.preset)}<span><strong>${esc(p.name)}</strong><small>${esc(p.base_url)}</small></span></button><div class="provider-model-tags">${p.models.slice(0,3).map(m=>`<span>${esc(m.model_name)}</span>`).join('')}${p.models.length>3?`<small>+${p.models.length-3}</small>`:''}</div><div class="provider-directory-state"><span>${window.StudioI18n.html(p.enabled?'已启用':'已停用')}</span><small>${window.StudioI18n.html(p.has_api_key?'· 已存密钥':'未配置')}</small></div><button class="icon-button" type="button" data-provider="${p.id}" aria-label="${window.StudioI18n.html('编辑供应商')}">›</button></article>`).join(''):`<p class="field-hint">${window.StudioI18n.html(query?'没有匹配的供应商':'还没有供应商。点击 + 开始配置。')}</p>`;
  }
  el('providerSearch').oninput=list;
  el('providerModelSearch').oninput=()=>{
    const query=el('providerModelSearch').value.toLowerCase();
    [...el('providerModelRows').children].forEach(row=>row.hidden=![row.querySelector('.model-alias').value,row.querySelector('.model-name').value].join(' ').toLowerCase().includes(query));
  };
  function addRow(model={}) {
    const row=document.createElement('div');row.className='provider-model-row';row.dataset.modelKind=model.kind||'text';
    row.innerHTML=`<div class="field model-kind-field"><label>${window.StudioI18n.html("模型类型")}<select class="model-kind"><option value="text" ${model.kind!=='image'?'selected':''}>${window.StudioI18n.html("文本")}</option><option value="image" ${model.kind==='image'?'selected':''}>${window.StudioI18n.html("图片")}</option></select></label></div><div class="field"><label>${window.StudioI18n.html("模型别名")}<input class="model-alias" maxlength="80" placeholder="${window.StudioI18n.html("例如 storyboard")}" value="${esc(model.alias||'')}"></label></div><div class="field model-name-field"><label>${window.StudioI18n.html("实际模型名")}<input class="model-name" list="discoveredModelNames" maxlength="256" placeholder="${window.StudioI18n.html("供应商返回的模型 ID")}" value="${esc(model.model_name||'')}"></label></div><div class="field"><label>${window.StudioI18n.html("输出 Tokens")}<input class="model-tokens" type="number" min="1" max="1048576" value="${model.max_output_tokens||4096}"></label></div><label class="mute-label"><input class="model-reasoning" type="checkbox" ${model.is_reasoning?'checked':''}>${window.StudioI18n.html(" 推理")}</label><button type="button" class="icon-button remove-model" aria-label="${window.StudioI18n.html("移除模型")}">×</button>`;
    row.querySelector('.remove-model').onclick=()=>{row.remove();mark();};el('providerModelRows').append(row);
  }
  function show(identity) {
    selected=identity;changed=false;notify('');el('providerTestResult').textContent='';
    el('providerModelSearch').value='';
    const p=current(), initial=p||data.presets.find(p=>p.id===data.default_preset);list();el('providerEditorTitle').textContent=p?.name||window.StudioI18n.t('添加供应商');el('providerEditorIcon').innerHTML=icon(p?.preset||initial.id);el('providerIdentity').value=p?.id||window.StudioI18n.t('保存后生成');
    el('providerPreset').innerHTML=data.presets.map(p=>`<option value="${p.id}" data-icon="${p.id}">${esc(window.StudioI18n.t(p.name))}</option>`).join('');
    el('providerPreset').value=p?.preset||initial?.id||'custom';el('providerName').value=p?.name||window.StudioI18n.t(initial?.name||'');el('providerURL').value=initial?.base_url||'';el('providerEnabled').checked=p?.enabled??true;
    el('providerKey').value='';el('clearProviderKey').checked=false;el('providerKeyState').textContent=p?.has_api_key?window.StudioI18n.t("已保存 · 留空保留"):window.StudioI18n.t("未配置");
    el('providerKey').placeholder=p?.has_api_key?window.StudioI18n.t("已保存，输入可替换"):window.StudioI18n.t("本地无鉴权服务可留空");
    el('providerUseForChat').checked=(p?.models||initial.models||[]).some(m=>m.kind!=='image')&&(!data.settings.default||data.settings.default.provider_id===selected);
    const models=(p?.models??initial?.models??[]);
    el('providerModelRows').innerHTML='';for(const model of models)addRow(model);if(!models.length)addRow();
    el('discoveredModelNames').innerHTML='';
    el('testModelSelect').innerHTML=p?.models.filter(m=>m.kind!=='image').map(m=>`<option value="${esc(m.alias)}">${esc(m.alias)} / ${esc(m.model_name)}</option>`).join('')||`<option value="">${window.StudioI18n.html("请先保存一个模型")}</option>`;
    lock(false);
  }
  function canLeave(){return !changed||confirm(window.StudioI18n.t("供应商有未保存修改，确定放弃？"));}
  function payload() {
    return {name:el('providerName').value,base_url:el('providerURL').value,preset:el('providerPreset').value,enabled:el('providerEnabled').checked,
      api_key:el('providerKey').value.trim(),clear_api_key:el('clearProviderKey').checked,updated:current()?.updated,
      models:[...el('providerModelRows').children].map(row=>({kind:row.querySelector('.model-kind').value,alias:row.querySelector('.model-alias').value.trim(),model_name:row.querySelector('.model-name').value.trim(),max_output_tokens:Number(row.querySelector('.model-tokens').value),is_reasoning:row.querySelector('.model-reasoning').checked})).filter(model=>model.alias||model.model_name)};

  }
  async function run(action) {if(busy)return;lock(true);try{await action();}catch(error){report(error.message,true);}finally{lock(false);}}
  function selectSection(next) {
    if(busy)return;
    section=next;
    el('settingsWorkspace').dataset.section=section;
    el('settingsProviders').hidden=section!=='providers';
    el('agentModelBindings').hidden=section!=='bindings';
    el('settingsWorkspace').querySelector('.settings-binding-actions').hidden=section!=='bindings';
    el('settingsSectionTitle').textContent=window.StudioI18n.t(section==='providers'?'供应商管理':'模型分工');
    el('settingsWorkspace').querySelectorAll('[data-settings-tab]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.settingsTab===section)));
    el('bindingSaveStatus').textContent=window.StudioI18n.t(bindingsChanged?'有未保存的修改':'');
    el('settingsWorkspace').querySelector('.models-content').scrollTop=0;
  }
  async function load() {
    if(loading)return loading;
    el('settingsStatus').textContent='';
    loading=(async()=>{data=await request('/api/model-providers');list();renderBindings();bindingsChanged=false;selectSection(section);})();
    try{await loading;}finally{loading=null;}
  }
  async function open() {
    if(window.StudioWorkspaceLayout.getPage()==='settings'){selectSection('providers');if(!data&&!loading)load().catch(error=>report(error.message,true));return;}
    window.StudioWorkspaceLayout.showSettings();
  }

  window.addEventListener('language-change',()=>{
    if(!data)return;
    if(!el('providerEditorDialog').open){window.StudioI18n.preserve(el('agentModelBindings'),renderBindings);list();selectSection(section);return;}
    const wasBusy=busy, discovery=el("discoveredModelNames").innerHTML;
    const snapshot=payload(), wasChanged=changed, rows=[...el('providerModelRows').children].map(row=>({kind:row.querySelector('.model-kind').value,alias:row.querySelector('.model-alias').value,model_name:row.querySelector('.model-name').value,max_output_tokens:row.querySelector('.model-tokens').value,is_reasoning:row.querySelector('.model-reasoning').checked}));
    window.StudioI18n.preserve(el('providerForm'),()=>{
      show(selected);
      el('providerModelRows').replaceChildren();
      for(const row of rows)addRow(row);
    });
    // show() clears secrets and model discovery; restore only the in-memory draft.
    el('providerPreset').value=snapshot.preset;
    el('providerEnabled').checked=snapshot.enabled;
    window.StudioI18n.preserve(document.querySelector('.agent-model-bindings'),renderBindings);
    el("discoveredModelNames").innerHTML=discovery;
    lock(wasBusy);
    changed=wasChanged;
    if(changed)notify(window.StudioI18n.t('有未保存的修改'));
    selectSection(section);
  });
  el('settingsWorkspace').querySelectorAll('[data-settings-tab]').forEach(button=>button.onclick=()=>selectSection(button.dataset.settingsTab));
  el('settingsWorkspace').querySelectorAll('[data-settings-models]').forEach(button=>button.onclick=()=>window.StudioWorkspaceLayout.showModels());
  el('navSettings').onclick=open;
  el('settingsBack').onclick=()=>window.StudioWorkspaceLayout.returnToWorkspace();
  window.addEventListener('workspace-before-navigate',event=>{
    if(event.detail.from!=='settings')return;
    if(busy){event.preventDefault();return;}
    if((changed||bindingsChanged)&&!confirm(window.StudioI18n.t('设置有未保存的修改，确定离开？'))){event.preventDefault();return;}
    changed=false;bindingsChanged=false;el('providerKey').value='';
  });
  window.addEventListener('workspace-layout',event=>{
    if(event.detail.page==='settings'&&!data&&!loading)load().catch(error=>report(error.message,true));
    if(event.detail.page!=='settings'&&data){el('providerKey').value='';data=null;}
  });
  window.addEventListener('beforeunload',event=>{
    if(window.StudioWorkspaceLayout?.getPage()==='settings'&&(changed||bindingsChanged||busy)){event.preventDefault();event.returnValue='';}
  });
  el('agentModelBindings').addEventListener('change',()=>{bindingsChanged=true;el('bindingSaveStatus').textContent=window.StudioI18n.t('有未保存的修改');});
  el('openModels').onclick=open;el('headerModels').onclick=open;
  function editProvider(identity){
    if(!data||busy)return;
    if(bindingsChanged){
      if(!confirm(window.StudioI18n.t('设置有未保存的修改，确定离开？')))return;
      bindingsChanged=false;renderBindings();el('bindingSaveStatus').textContent='';
    }
    show(identity);el('providerEditorDialog').showModal();el('providerEditorDialog').querySelector('.provider-editor-scroll').scrollTop=0;
  }
  el('addProvider').onclick=()=>editProvider(null);
  el('providerList').onclick=event=>{const item=event.target.closest('[data-provider]');if(item)editProvider(item.dataset.provider);};
  const formEdited = event => {if(!['testModelSelect','providerModelSearch'].includes(event.target.id))mark();};
  el('providerForm').addEventListener('input',formEdited);el('providerForm').addEventListener('change',formEdited);
  el('providerModelRows').addEventListener('change',()=>{
    if(![...el('providerModelRows').querySelectorAll('.model-kind')].some(node=>node.value==='text'))el('providerUseForChat').checked=false;
  });
  el('providerEnabled').addEventListener('change',()=>{if(!el('providerEnabled').checked)el('providerUseForChat').checked=false;mark();});
  el('providerPreset').onchange=()=>{
    const preset=data.presets.find(p=>p.id===el('providerPreset').value);if(!preset)return;
    el('providerEditorIcon').innerHTML=icon(preset.id);
    el('providerName').value=preset.id==='custom'?'':window.StudioI18n.t(preset.name);el('providerURL').value=preset.base_url;
    el('providerModelRows').innerHTML='';for(const m of preset.models)addRow(m);if(!preset.models.length)addRow();mark();
  };
  el('addModelRow').onclick=()=>{addRow();mark();};
  el('providerForm').onsubmit=event=>{event.preventDefault();run(async()=>{
    const before=new Set(data.providers.map(p=>p.id));const body=payload(), useForChat=el('providerUseForChat').checked;
    const main=body.models.find(m=>m.kind!=='image'&&data.settings.default?.provider_id===selected&&m.alias===data.settings.default.model_alias)||body.models.find(m=>m.kind!=='image'&&!m.is_reasoning)||body.models.find(m=>m.kind!=='image');
    if(useForChat&&(!body.enabled||!main))throw Error(window.StudioI18n.t('主对话模型需要已启用的文本模型'));
    data=await request('/api/model-providers'+(selected?'/'+selected:''),body,selected?'PUT':'POST');
    el('providerKey').value='';selected=selected||data.providers.find(p=>!before.has(p.id)).id;
    // The provider is already persisted even if updating the main model fails.
    show(selected);renderBindings();bindingsChanged=false;lock(true);
    if(useForChat){
      data=await request('/api/agent-models',{default:{provider_id:selected,model_alias:main.alias},roles:data.settings.roles},'PUT');renderBindings();
    }
    const choice=data.settings.default, provider=data.providers.find(p=>p.id===choice?.provider_id);
    notify(provider?window.StudioI18n.t("已保存 · 对话正在使用 {0}",[provider.name+' / '+choice.model_alias]):window.StudioI18n.t("供应商已保存"));
    changed=false;el('providerEditorDialog').close();list();
    window.dispatchEvent(new Event('model-providers-changed'));
  });};
  el('deleteProvider').onclick=()=>{if(!selected||!confirm(window.StudioI18n.t("删除此供应商？引用它的 Agent 模型绑定也会清除。")))return;run(async()=>{data=await request('/api/model-providers/'+selected,{},'DELETE');changed=false;el('providerEditorDialog').close();list();renderBindings();window.dispatchEvent(new Event('model-providers-changed'));});};
  el('discoverModels').onclick=()=>run(async()=>{
    if(changed)throw Error(window.StudioI18n.t("请先保存供应商，再获取模型列表"));
    report(window.StudioI18n.t("正在读取模型列表…"));const result=await request(`/api/model-providers/${selected}/models`,{});
    el('discoveredModelNames').innerHTML=result.models.map(name=>`<option value="${esc(name)}"></option>`).join('');
    // Populate a starter row only when there is no configured model, otherwise preserve edits.
    if(!current().models.length&&result.models.length){el('providerModelRows').innerHTML='';for(const name of result.models.slice(0,20))addRow({alias:name.replace(/[^A-Za-z0-9_.\-/]/g,'_').slice(0,80),model_name:name});changed=true;notify(window.StudioI18n.t("已填入模型列表，请保存"));}
    report(window.StudioI18n.t("发现 {0} 个模型，可在实际模型名输入框中选择{1}。", [result.models.length, result.models.length>20?window.StudioI18n.t("；首次最多填入 20 个"):'']));
  });
  el('testProvider').onclick=()=>run(async()=>{
    if(changed)throw Error(window.StudioI18n.t("请先保存供应商，再测试连接"));
    report(window.StudioI18n.t("正在测试，将发起一次短文本请求，可能产生少量费用…"));
    const result=await request(`/api/model-providers/${selected}/test`,{model_alias:el('testModelSelect').value});
    report(`${window.StudioI18n.t(result.message)} · ${result.model} · ${result.latency_ms} ms`);
  });
  el('saveAgentModels').onclick=()=>run(async()=>{
    if(changed)throw Error(window.StudioI18n.t("请先保存当前供应商修改"));
    const roles={};for(const role of data.roles)roles[role.id]=decodeChoice(el('role-'+role.id).value);
    data=await request('/api/agent-models',{default:decodeChoice(el('defaultAgentModel').value),roles},'PUT');renderBindings();bindingsChanged=false;report(window.StudioI18n.t("Agent 默认模型和角色分工已保存"));
    window.dispatchEvent(new Event('model-providers-changed'));
  });
  el('startModelChat').onclick=()=>{
    if(busy||!canLeave())return;
    window.StudioWorkspaceLayout.returnToWorkspace();
    if(window.StudioWorkspaceLayout.getPage()==='settings')return;
    window.StudioChatLayout.toggle(true);
    el('chatInput').focus();
  };
  function closeEditor(){if(!busy&&canLeave())el('providerEditorDialog').close();}
  el('closeProviderEditor').onclick=closeEditor;el('cancelProviderEditor').onclick=closeEditor;
  el('providerEditorDialog').addEventListener('cancel',event=>{if(busy||!canLeave())event.preventDefault();});
  el('providerEditorDialog').addEventListener('close',()=>{changed=false;el('providerKey').value='';});
  el('duplicateProvider').onclick=()=>{
    if(busy||!canLeave())return;
    const draft=payload();show(null);
    el('providerName').value=draft.name+' '+window.StudioI18n.t('副本');el('providerURL').value=draft.base_url;el('providerPreset').value=draft.preset;
    el('providerEditorIcon').innerHTML=icon(draft.preset);
    el('providerModelRows').replaceChildren();for(const model of draft.models)addRow(model);
    el('providerUseForChat').checked=false;el('providerEnabled').checked=draft.enabled;mark();
  };
  let imageConfig, imageBusy=false;
  async function openImageAPI(){
    try{
      imageConfig=await request('/api/image-editor/moark');
      el('imageApiKey').value='';el('imageApiClear').checked=false;el('imageApiMessage').textContent='';
      el('imageApiKeyState').textContent=window.StudioI18n.t(imageConfig.has_api_key?'已保存 · 留空保留':'未配置');
      el('imageApiDialog').showModal();
    }catch(error){alert(error.message);}
  }
  el('openImageAPI').onclick=openImageAPI;el('headerImageModels').onclick=openImageAPI;
  el('imageApiForm').onsubmit=async event=>{
    event.preventDefault();if(imageBusy)return;imageBusy=true;
    const button=el('imageApiForm').querySelector('[type=submit]');button.disabled=true;
    try{
      imageConfig=await request('/api/image-editor/moark',{updated:imageConfig.updated,api_key:el('imageApiKey').value.trim(),clear_api_key:el('imageApiClear').checked},'PUT');
      el('imageApiDialog').close();window.dispatchEvent(new Event('model-providers-changed'));
    }catch(error){el('imageApiMessage').textContent=error.message;}
    finally{imageBusy=false;button.disabled=false;}
  };
  el('imageApiDialog').querySelector('.close-dialog').onclick=()=>{if(!imageBusy)el('imageApiDialog').close();};
  el('imageApiDialog').addEventListener('cancel',event=>{if(imageBusy)event.preventDefault();});
  el('imageApiDialog').addEventListener('close',()=>{el('imageApiKey').value='';});
})();
