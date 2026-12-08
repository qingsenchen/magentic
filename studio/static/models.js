'use strict';
(() => {
  const el = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let data = null, selected = null, changed = false, busy = false;
  const report = (message, error = false) => {
    const result=el('providerTestResult');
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
    return data.providers.filter(p=>!p.models.length||p.models.some(m=>m.kind!=='image')).sort((a,b)=>rank(a.preset)-rank(b.preset)||a.name.localeCompare(b.name,window.StudioI18n.locale));
  }
  function mark() {changed=true;notify(window.StudioI18n.t("有未保存的修改"));report('');}
  function lock(value) {
    busy=value;
    el('modelsDialog').querySelectorAll('button,input,select').forEach(node=>node.disabled=value);
    if(!value){el('deleteProvider').disabled=!selected;el('testProvider').disabled=!selected||!current()?.models.length;el('discoverModels').disabled=!selected;el('startModelChat').disabled=!(data?.settings.default||data?.settings.roles.planner);}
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
    el('providerList').innerHTML=orderedProviders().length?orderedProviders().map(p=>`<button type="button" class="provider-item ${p.id===selected?'active':''}" data-provider="${p.id}">${icon(p.preset)}<span class="provider-item-text"><strong>${esc(p.name)}</strong><small>${window.StudioI18n.html("{0} · {1} 个模型 {2}", [p.enabled?window.StudioI18n.t("已启用"):window.StudioI18n.t("已停用"), p.models.filter(m=>m.kind!=='image').length, p.has_api_key?window.StudioI18n.t("· 已存密钥"):''])}</small></span></button>`).join(''):`<p class="field-hint">${window.StudioI18n.html("还没有供应商。点击 + 开始配置。")}</p>`;
  }
  function addRow(model={}) {
    const row=document.createElement('div');row.className='provider-model-row';row.dataset.modelKind=model.kind||'text';
    row.innerHTML=`<div class="field"><label>${window.StudioI18n.html("模型别名")}<input class="model-alias" maxlength="80" placeholder="${window.StudioI18n.html("例如 storyboard")}" value="${esc(model.alias||'')}"></label></div><div class="field model-name-field"><label>${window.StudioI18n.html("实际模型名")}<input class="model-name" list="discoveredModelNames" maxlength="256" placeholder="${window.StudioI18n.html("供应商返回的模型 ID")}" value="${esc(model.model_name||'')}"></label></div><div class="field"><label>${window.StudioI18n.html("输出 Tokens")}<input class="model-tokens" type="number" min="1" max="1048576" value="${model.max_output_tokens||4096}"></label></div><label class="mute-label"><input class="model-reasoning" type="checkbox" ${model.is_reasoning?'checked':''}>${window.StudioI18n.html(" 推理")}</label><button type="button" class="icon-button remove-model" aria-label="${window.StudioI18n.html("移除模型")}">×</button>`;
    row.querySelector('.remove-model').onclick=()=>{row.remove();mark();};el('providerModelRows').append(row);
  }
  function show(identity) {
    selected=identity;changed=false;notify('');report('');
    const p=current(), initial=p||data.presets.find(p=>p.id===data.default_preset);list();el('providerHeading').textContent=p?window.StudioI18n.t("编辑供应商"):window.StudioI18n.t("添加供应商");
    el('providerPreset').innerHTML=data.presets.map(p=>`<option value="${p.id}" data-icon="${p.id}">${esc(window.StudioI18n.t(p.name))}</option>`).join('');
    el('providerPreset').value=p?.preset||initial?.id||'custom';el('providerName').value=p?.name||window.StudioI18n.t(initial?.name||'');el('providerURL').value=initial?.base_url||'';el('providerEnabled').checked=p?.enabled??true;
    el('providerKey').value='';el('clearProviderKey').checked=false;el('providerKeyState').textContent=p?.has_api_key?window.StudioI18n.t("已保存 · 留空保留"):window.StudioI18n.t("未配置");
    el('providerKey').placeholder=p?.has_api_key?window.StudioI18n.t("已保存，输入可替换"):window.StudioI18n.t("本地无鉴权服务可留空");
    el('providerUseForChat').checked=!data.settings.default||data.settings.default.provider_id===selected;
    const models=(p?.models??initial?.models??[]).filter(m=>m.kind!=='image');
    el('providerModelRows').innerHTML='';for(const model of models)addRow(model);if(!models.length)addRow();
    el('discoveredModelNames').innerHTML='';
    el('testModelSelect').innerHTML=p?.models.filter(m=>m.kind!=='image').map(m=>`<option value="${esc(m.alias)}">${esc(m.alias)} / ${esc(m.model_name)}</option>`).join('')||`<option value="">${window.StudioI18n.html("请先保存一个模型")}</option>`;
    lock(false);
  }
  function canLeave(){return !changed||confirm(window.StudioI18n.t("供应商有未保存修改，确定放弃？"));}
  function payload() {
    return {name:el('providerName').value,base_url:el('providerURL').value,preset:el('providerPreset').value,enabled:el('providerEnabled').checked,
      api_key:el('providerKey').value.trim(),clear_api_key:el('clearProviderKey').checked,updated:current()?.updated,
      models:[...[...el('providerModelRows').children].map(row=>({kind:'text',alias:row.querySelector('.model-alias').value.trim(),model_name:row.querySelector('.model-name').value.trim(),max_output_tokens:Number(row.querySelector('.model-tokens').value),is_reasoning:row.querySelector('.model-reasoning').checked})).filter(model=>model.alias||model.model_name),...(current()?.models.filter(m=>m.kind==='image')||[])]};
  }
  async function run(action) {if(busy)return;lock(true);try{await action();}catch(error){report(error.message,true);}finally{lock(false);}}
  async function open() {
    try{data=await request('/api/model-providers');show(orderedProviders()[0]?.id||null);renderBindings();el('modelsDialog').showModal();}catch(error){alert(error.message);}
  }
  window.addEventListener('language-change',()=>{
    if(!data)return;
    const wasBusy=busy, discovery=el("discoveredModelNames").innerHTML;
    const snapshot=payload(), wasChanged=changed, rows=[...el('providerModelRows').children].map(row=>({kind:row.dataset.modelKind||'text',alias:row.querySelector('.model-alias').value,model_name:row.querySelector('.model-name').value,max_output_tokens:row.querySelector('.model-tokens').value,is_reasoning:row.querySelector('.model-reasoning').checked}));
    window.StudioI18n.preserve(el('providerForm'),()=>{
      show(selected);
      el('providerModelRows').replaceChildren();
      for(const row of rows)addRow(row);
    });
    // show() clears secrets and model discovery; restore only the in-memory draft.
    el('providerPreset').value=snapshot.preset;
    window.StudioI18n.preserve(document.querySelector('.agent-model-bindings'),renderBindings);
    el("discoveredModelNames").innerHTML=discovery;
    lock(wasBusy);
    changed=wasChanged;
    if(changed)notify(window.StudioI18n.t('有未保存的修改'));
  });
  el('modelsDialog').querySelectorAll('[data-model-section]').forEach(button=>{
    button.onclick=()=>{
      const target=el(button.dataset.modelSection);
      target.scrollIntoView({block:'start'});
      if(target.id==='agentModelBindings')el('defaultAgentModel').focus({preventScroll:true});
    };
  });
  el('openModels').onclick=open;el('headerModels').onclick=open;
  el('addProvider').onclick=()=>{if(canLeave())show(null);};
  el('providerList').onclick=event=>{const item=event.target.closest('[data-provider]');if(item&&canLeave())show(item.dataset.provider);};
  const formEdited = event => {if(event.target.id !== 'testModelSelect')mark();};
  el('providerForm').addEventListener('input',formEdited);el('providerForm').addEventListener('change',formEdited);
  el('providerEnabled').addEventListener('change',()=>{if(!el('providerEnabled').checked)el('providerUseForChat').checked=false;});
  el('providerPreset').onchange=()=>{
    const preset=data.presets.find(p=>p.id===el('providerPreset').value);if(!preset)return;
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
    show(selected);renderBindings();lock(true);
    if(useForChat){
      data=await request('/api/agent-models',{default:{provider_id:selected,model_alias:main.alias},roles:data.settings.roles},'PUT');renderBindings();
    }
    const choice=data.settings.default, provider=data.providers.find(p=>p.id===choice?.provider_id);
    notify(provider?window.StudioI18n.t("已保存 · 对话正在使用 {0}",[provider.name+' / '+choice.model_alias]):window.StudioI18n.t("供应商已保存"));
    window.dispatchEvent(new Event('model-providers-changed'));
  });};
  el('deleteProvider').onclick=()=>{if(!selected||!confirm(window.StudioI18n.t("删除此供应商？引用它的 Agent 模型绑定也会清除。")))return;run(async()=>{data=await request('/api/model-providers/'+selected,{},'DELETE');show(orderedProviders()[0]?.id||null);renderBindings();notify(window.StudioI18n.t("供应商已删除"));});};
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
    data=await request('/api/agent-models',{default:decodeChoice(el('defaultAgentModel').value),roles},'PUT');renderBindings();report(window.StudioI18n.t("Agent 默认模型和角色分工已保存"));
    window.dispatchEvent(new Event('model-providers-changed'));
  });
  el('startModelChat').onclick=()=>{
    if(busy||!canLeave())return;
    el('modelsDialog').close();
    window.StudioChatLayout.toggle(true);
    el('chatInput').focus();
  };
  el('modelsDialog').addEventListener('close',()=>{el('providerKey').value='';});
  el('modelsDialog').addEventListener('cancel',event=>{if(busy||!canLeave())event.preventDefault();});
  el('modelsDialog').querySelector('.close-dialog').onclick=()=>{if(!busy&&canLeave())el('modelsDialog').close();};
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
