'use strict';
/** Settings own connections; text configuration and generation adapters are separate. */
(() => {
  const el=id=>document.getElementById(id), t=(...args)=>window.StudioI18n.t(...args);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let data, selected=null, changed=false, bindingsChanged=false, textChanged=false, busy=false, section='providers', loading;
  const dirty=()=>changed||bindingsChanged||textChanged;
  const icon=preset=>`<svg class="provider-icon" aria-hidden="true"><use href="/provider-icons.svg#${data.presets.some(p=>p.id===preset)?preset:'custom'}"/></svg>`;
  const current=()=>data?.providers.find(p=>p.id===selected);
  async function request(url,body,method='POST'){
    const response=await fetch(url,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();if(!response.ok)throw Error(t(result.error||'请求失败'));return result;
  }
  function report(message,error=false){
    const node=el(el('providerEditorDialog').open?'providerTestResult':section==='bindings'?'bindingSaveStatus':'settingsStatus');
    node.textContent=message;node.classList.toggle('error',error);node.setAttribute('role',error?'alert':'status');
    if(error)node.scrollIntoView({block:'nearest'});
  }
  function lock(value){
    busy=value;
    for(const root of [el('settingsWorkspace'),el('providerEditorDialog')])root.querySelectorAll('button,input,select').forEach(n=>n.disabled=value);
    if(!value){el('deleteProvider').disabled=!selected;el('duplicateProvider').disabled=!selected;el('startModelChat').disabled=!data?.settings.default;}
  }
  async function run(action){if(busy)return;lock(true);try{await action();}catch(e){report(e.message,true);}finally{lock(false);}}
  function mark(){changed=true;el('providerDirty').textContent=t('有未保存的修改');report('');}
  function list(){
    const query=el('providerSearch').value.trim().toLowerCase();
    const rank=p=>data.presets.findIndex(item=>item.id===p.preset);
    const providers=[...data.providers].sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name)).filter(p=>[p.name,p.base_url,...p.available_models.map(m=>m.model_name)].join(' ').toLowerCase().includes(query));
    el('providerList').innerHTML=providers.length?providers.map(p=>`<article class="provider-directory-row"><button type="button" class="provider-summary" data-provider="${p.id}">${icon(p.preset)}<span><strong>${esc(p.name)}</strong><small>${esc(p.base_url)}</small></span></button><div class="provider-directory-state"><span>${t(p.enabled?'已启用':'已停用')}</span><small>${t(p.has_api_key?'· 已存密钥':'未配置')}</small></div><button class="icon-button" data-provider="${p.id}" type="button" aria-label="${t('编辑供应商')}">›</button></article>`).join(''):`<p class="field-hint">${t(query?'没有匹配的供应商':'还没有供应商。点击 + 开始配置。')}</p>`;
  }
  const encode=choice=>choice?choice.provider_id+':'+choice.model_alias:'';
  const decode=value=>{if(!value)return null;const i=value.indexOf(':');return {provider_id:value.slice(0,i),model_alias:value.slice(i+1)};};
  function options(){return `<option value="">${t('使用默认模型')}</option>`+data.providers.filter(p=>p.enabled).flatMap(p=>p.available_models.filter(m=>(m.kind||'text')==='text').map(m=>`<option value="${p.id}:${esc(m.alias)}">${esc(p.name)} / ${esc(m.alias)} · ${esc(m.model_name)}</option>`)).join('');}
  function bindings(){
    el('defaultAgentModel').innerHTML=options();el('defaultAgentModel').value=encode(data.settings.default);
    el('agentRoleBindings').innerHTML=data.roles.map(r=>`<div class="field"><label for="role-${r.id}">${esc(t(r.name))}<span>${esc(t(r.description))}</span></label><select id="role-${r.id}">${options()}</select></div>`).join('');
    for(const role of data.roles)el('role-'+role.id).value=encode(data.settings.roles[role.id]);
  }
  function addRow(model={}){
    const row=document.createElement('div');row.className='provider-model-row';
    row.innerHTML=`<div class="field"><label>${t('模型别名')}<input class="model-alias" value="${esc(model.alias||'')}" maxlength="80"></label></div><div class="field"><label>${t('实际模型名')}<input class="model-name" value="${esc(model.model_name||'')}" maxlength="256"></label></div><div class="field"><label>${t('输出 Tokens')}<input type="number" class="model-tokens" value="${model.max_output_tokens||4096}" min="1" max="1048576"></label></div><label class="mute-label"><input type="checkbox" class="model-reasoning" ${model.is_reasoning?'checked':''}>${t('推理')}</label><button type="button" class="icon-button" aria-label="${t('移除模型')}">×</button>`;
    row.querySelector('button').onclick=()=>{row.remove();textChanged=true;};el('providerModelRows').append(row);
  }
  function textModels(){
    const p=data.providers.find(p=>p.id===el('textModelProvider').value);
    el('providerModelRows').replaceChildren();for(const m of p?.models||[])if((m.kind||'text')==='text')addRow(m);
    el('textModelStatus').textContent='';
  }
  function renderTextProviders(){
    const previous=el('textModelProvider').value;
    el('textModelProvider').innerHTML=data.providers.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('');
    if(data.providers.some(p=>p.id===previous))el('textModelProvider').value=previous;textModels();
  }
  function selectSection(next){
    section=next;el('settingsWorkspace').dataset.section=section;
    el('settingsProviders').hidden=section!=='providers';el('agentModelBindings').hidden=section!=='bindings';
    el('settingsWorkspace').querySelector('.settings-binding-actions').hidden=section!=='bindings';
    el('settingsSectionTitle').textContent=t(section==='providers'?'供应商管理':'模型分工');
    el('settingsWorkspace').querySelectorAll('[data-settings-tab]').forEach(n=>n.setAttribute('aria-selected',String(n.dataset.settingsTab===section)));
  }
  async function load(){
    if(loading)return loading;
    loading=(async()=>{data=await request('/api/model-providers');list();bindings();renderTextProviders();selectSection(section);lock(false);})();
    try{await loading;}finally{loading=null;}
  }
  function show(id){
    selected=id;changed=false;const p=current(),preset=p||data.presets.find(p=>p.id===data.default_preset);
    el('providerEditorTitle').textContent=p?.name||t('添加供应商');el('providerEditorIcon').innerHTML=icon(preset.preset||preset.id);
    el('providerIdentity').value=id||t('保存后生成');
    el('providerPreset').innerHTML=data.presets.map(p=>`<option value="${p.id}" data-icon="${p.id}">${esc(t(p.name))}</option>`).join('');
    el('providerPreset').value=p?.preset||preset.id;el('providerName').value=p?.name||t(preset.name);
    el('providerURL').value=preset.base_url;el('providerEnabled').checked=p?.enabled??true;
    el('providerKey').value='';el('clearProviderKey').checked=false;el('providerKeyState').textContent=t(p?.has_api_key?'已保存 · 留空保留':'未配置');
    el('providerDirty').textContent='';el('providerTestResult').textContent='';lock(false);
  }
  function edit(id){if(!data||busy)return;if((textChanged||bindingsChanged)&&!confirm(t('设置有未保存的修改，确定离开？')))return;textChanged=bindingsChanged=false;bindings();renderTextProviders();show(id);el('providerEditorDialog').showModal();}
  function close(){if(!busy&&(!changed||confirm(t('供应商有未保存修改，确定放弃？'))))el('providerEditorDialog').close();}
  async function open(id){
    if(window.StudioWorkspaceLayout.getPage()==='settings'&&data){selectSection('providers');if(id)edit(id);return;}
    window.StudioWorkspaceLayout.showSettings();if(window.StudioWorkspaceLayout.getPage()!=='settings')return;
    selectSection('providers');await load();if(id)edit(id);
  }
  window.StudioProviderSettings={open};
  for(const id of ['navSettings','openModels','headerModels','openImageAPI','headerImageModels','openVideoAPI','headerVideoAPISettings'])el(id).onclick=()=>open().catch(e=>report(e.message,true));
  el('addProvider').onclick=()=>edit(null);el('providerList').onclick=e=>{const n=e.target.closest('[data-provider]');if(n)edit(n.dataset.provider);};
  el('providerSearch').oninput=()=>data&&list();
  el('providerForm').oninput=mark;el('providerForm').onchange=mark;el('providerEnabled').onchange=mark;
  el('providerPreset').onchange=()=>{const p=data.presets.find(p=>p.id===el('providerPreset').value);el('providerEditorIcon').innerHTML=icon(p.id);el('providerName').value=p.id==='custom'?'':t(p.name);el('providerURL').value=p.base_url;mark();};
  el('providerForm').onsubmit=e=>{e.preventDefault();run(async()=>{
    data=await request('/api/model-providers'+(selected?'/'+selected:''),{name:el('providerName').value,preset:el('providerPreset').value,base_url:el('providerURL').value,enabled:el('providerEnabled').checked,api_key:el('providerKey').value.trim(),clear_api_key:el('clearProviderKey').checked,updated:current()?.updated},selected?'PUT':'POST');
    changed=false;el('providerKey').value='';el('providerEditorDialog').close();list();
    window.StudioI18n.preserve(el('agentModelBindings'),bindings);renderTextProviders();
    window.dispatchEvent(new Event('model-providers-changed'));
  });};
  el('deleteProvider').onclick=()=>{if(selected&&confirm(t('删除此供应商？引用它的 Agent 模型绑定也会清除。')))run(async()=>{data=await request('/api/model-providers/'+selected,{},'DELETE');changed=false;el('providerEditorDialog').close();list();bindings();renderTextProviders();window.dispatchEvent(new Event('model-providers-changed'));});};
  el('duplicateProvider').onclick=()=>{if(changed&&!confirm(t('供应商有未保存修改，确定放弃？')))return;const p=current();show(null);el('providerName').value=p.name+' '+t('副本');el('providerURL').value=p.base_url;el('providerPreset').value=p.preset;el('providerEditorIcon').innerHTML=icon(p.preset);mark();};
  el('closeProviderEditor').onclick=close;el('cancelProviderEditor').onclick=close;
  el('providerEditorDialog').addEventListener('cancel',e=>{if(busy||changed&&!confirm(t('供应商有未保存修改，确定放弃？')))e.preventDefault();});
  el('providerEditorDialog').addEventListener('close',()=>{changed=false;el('providerKey').value='';});
  el('settingsBack').onclick=()=>window.StudioWorkspaceLayout.returnToWorkspace();
  el('settingsWorkspace').querySelectorAll('[data-settings-tab]').forEach(n=>n.onclick=()=>selectSection(n.dataset.settingsTab));
  el('settingsWorkspace').querySelectorAll('[data-settings-models]').forEach(n=>n.onclick=()=>window.StudioWorkspaceLayout.showModels());
  el('agentModelBindings').addEventListener('change',e=>{if(!e.target.closest('#textModelSettings'))bindingsChanged=true;});
  let previousTextProvider='';
  el('textModelProvider').onfocus=()=>{previousTextProvider=el('textModelProvider').value;};
  el('textModelProvider').onchange=()=>{if(textChanged&&!confirm(t('设置有未保存的修改，确定离开？'))){el('textModelProvider').value=previousTextProvider;return;}textChanged=false;textModels();};
  el('textModelForm').oninput=e=>{if(e.target.id!=='textModelProvider')textChanged=true;};
  el('addModelRow').onclick=()=>{addRow();textChanged=true;};
  el('textModelForm').onsubmit=e=>{e.preventDefault();run(async()=>{
    if(bindingsChanged&&!confirm(t('设置有未保存的修改，确定离开？')))return;
    const id=el('textModelProvider').value;if(!id)throw Error(t('请先配置模型'));
    const models=[...el('providerModelRows').children].map(row=>({alias:row.querySelector('.model-alias').value.trim(),model_name:row.querySelector('.model-name').value.trim(),max_output_tokens:Number(row.querySelector('.model-tokens').value),is_reasoning:row.querySelector('.model-reasoning').checked}));
    data=await request('/api/provider-models/'+id,{models,updated:data.providers.find(p=>p.id===id).updated},'PUT');
    textChanged=false;bindings();bindingsChanged=false;renderTextProviders();report(t('已保存'));window.dispatchEvent(new Event('model-providers-changed'));
  });};
  el('saveAgentModels').onclick=()=>run(async()=>{
    if(textChanged)throw Error(t('请先保存文本模型'));
    const roles=Object.fromEntries(data.roles.map(r=>[r.id,decode(el('role-'+r.id).value)]));
    data=await request('/api/agent-models',{default:decode(el('defaultAgentModel').value),roles},'PUT');bindingsChanged=false;bindings();report(t('Agent 默认模型和角色分工已保存'));window.dispatchEvent(new Event('model-providers-changed'));
  });
  el('startModelChat').onclick=()=>{window.StudioWorkspaceLayout.returnToWorkspace();if(window.StudioWorkspaceLayout.getPage()==='settings')return;window.StudioChatLayout.toggle(true);el('chatInput').focus();};
  window.addEventListener('workspace-before-navigate',e=>{if(e.detail.from!=='settings')return;if(busy||dirty()&&!confirm(t('设置有未保存的修改，确定离开？'))){e.preventDefault();return;}changed=bindingsChanged=textChanged=false;el('providerKey').value='';});
  window.addEventListener('workspace-layout',e=>{if(e.detail.page==='settings'&&!data)load().catch(err=>report(err.message,true));else if(e.detail.page!=='settings')data=null;});
  window.addEventListener('beforeunload',e=>{if(dirty()||busy){e.preventDefault();e.returnValue='';}});
  window.addEventListener('language-change',()=>{if(!data)return;if(el('providerEditorDialog').open)el('providerEditorIcon').innerHTML=icon(el('providerPreset').value);list();window.StudioI18n.preserve(el('agentModelBindings'),()=>{bindings();});selectSection(section);});
})();
