'use strict';
(() => {
  const el=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const names={get_project:'读取项目',rename_project:'重命名项目',add_scene:'添加分镜',update_scene:'修改分镜',duplicate_scene:'复制分镜',delete_scene:'删除分镜',reorder_scenes:'调整顺序',generate_scenes:'提交生成',export_video:'导出整片',list_jobs:'查看任务',cancel_job:'移除排队任务',preview_scene:'预览分镜'};
  let identity=null, selected=null, running=false, polling=false, config=null, signature='', draft=new Map(), previews=new Set();
  const bridge=()=>window.StudioAgentBridge;
  async function request(path,body){const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();if(!response.ok)throw Error(value.error||'请求失败');return value;}
  function modelInfo(){
    if(!config)return;
    const choice=config.settings.roles[el('chatRole').value]||config.settings.default;
    const provider=config.providers.find(p=>p.id===choice?.provider_id&&p.enabled);
    const model=provider?.models.find(m=>m.alias===choice?.model_alias);
    el('chatModelInfo').textContent=model?`${provider.name} / ${model.alias} · 支持工具调用的模型`:'尚未配置模型，点击“配置模型”选择默认模型';
    el('chatSend').disabled=running||!model;
  }
  async function loadConfig(){try{config=await request('/api/model-providers');modelInfo();}catch(err){el('chatModelInfo').textContent=err.message;}}
  function lock(value){running=value;bridge()?.lock(value);el('chatRole').disabled=value;el('chatInput').disabled=value;modelInfo();}
  function toolMarkup(event){
    const c=event.content, ok=c.ok;
    return `<details class="chat-tool ${ok?'success':'failure'}"><summary><span>${ok?'✓':'!'} ${esc(names[c.name]||c.name)}</span><span>${ok?'已执行':'未完成'}</span></summary><pre>${esc(JSON.stringify(ok?c.result:{error:c.error},null,2))}</pre></details>`;
  }
  function render(data){
    const previous=el('chatMessages').scrollHeight-el('chatMessages').scrollTop-el('chatMessages').clientHeight;
    const key=JSON.stringify(data);
    if(key!==signature){signature=key;el('chatMessages').innerHTML=data.runs.length?data.runs.map(run=>{
      const cards=run.events.filter(e=>e.kind==='assistant'||e.kind==='tool_result').map(e=>e.kind==='assistant'?`<div class="chat-assistant"><span class="chat-author">SHAPEMOVE</span><div>${esc(e.content.text)}</div></div>`:toolMarkup(e)).join('');
      const lastStatus=run.events.filter(e=>e.kind==='status').at(-1)?.content.text||'正在准备…';
      return `<section class="chat-turn"><div class="chat-user">${esc(run.user_text)}</div><div class="chat-model-label">${esc(run.model_label)}</div>${cards}${run.status==='running'?`<div class="chat-thinking"><i></i>${esc(lastStatus)}</div>`:''}${run.error?`<div class="chat-error">${esc(run.error)}</div>`:''}</section>`;
    }).join(''):`<div class="chat-welcome"><div class="ai-orbit">✦</div><h3>从想法，到下一幕</h3><p>我可以为你拆分故事、修改镜头描述，也能调整剪辑并提交生成。</p><button class="chat-example" data-message="先阅读当前项目，给我分镜改进建议，不要开始生成。">分析当前分镜 ↗</button><button class="chat-example" data-message="新增一个5秒的收尾镜头，先只创建分镜，不生成视频。">添加一个收尾镜头 ↗</button><div class="chat-plugin-note">插件驱动 · 项目工具已连接</div></div>`;
      if(previous<80||!data.runs.length)el('chatMessages').scrollTop=el('chatMessages').scrollHeight;
    }
    const active=data.runs.find(r=>r.status==='running');lock(!!active);
    el('chatStatus').textContent=active?'AI 正在处理，项目编辑暂时锁定，可继续预览。':'AI 可直接编辑项目；生成和导出会加入任务队列。';
    let preview=null;
    for(const run of data.runs)for(const e of run.events){if(e.kind==='tool_result'&&e.content.ok&&e.content.result?.preview_scene_id&&!previews.has(e.seq)){previews.add(e.seq);preview=e.content.result.preview_scene_id;}}
    return preview;
  }
  async function poll(){
    if(!identity||polling)return;polling=true;const target=identity;
    try{
      const data=await request(`/api/projects/${target}/chat`);if(identity!==target)return;
      const hadRun=running,old=signature;const preview=render(data);
      if((hadRun||running||preview)&&old!==signature)await bridge().sync(target,preview);
    }catch(err){el('chatStatus').textContent=err.message;}finally{polling=false;}
  }
  function toggle(open){el('aiPanel').hidden=!open;document.querySelector('.workspace').classList.toggle('chat-hidden',!open);el('toggleChat').setAttribute('aria-expanded',String(open));localStorage.setItem('shapemove-chat-open',open?'1':'0');}
  el('toggleChat').onclick=()=>toggle(el('aiPanel').hidden);el('closeChat').onclick=()=>toggle(false);
  el('chatModelConfig').onclick=()=>el('headerModels').click();
  el('modelsDialog').addEventListener('close',loadConfig);
  el('chatRole').onchange=modelInfo;
  el('chatMessages').onclick=event=>{const button=event.target.closest('[data-message]');if(button){el('chatInput').value=button.dataset.message;el('chatInput').focus();}};
  el('chatInput').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();el('chatForm').requestSubmit();}};
  el('chatInput').oninput=()=>{if(identity)draft.set(identity,el('chatInput').value);};
  el('chatForm').onsubmit=async event=>{
    event.preventDefault();if(running||!identity)return;const text=el('chatInput').value.trim();if(!text)return;
    const target=identity;
    try{
      el('chatSend').disabled=true;const context=await bridge().prepare();lock(true);
      await request(`/api/projects/${target}/chat`,{message:text,role:el('chatRole').value,revision:context.revision,selected_scene:context.selected_scene});
      if(identity===target){el('chatInput').value='';draft.delete(target);await poll();}
    }catch(err){lock(false);el('chatStatus').textContent=err.message;}
  };
  window.addEventListener('workspace-state',event=>{
    const context=event.detail;
    el('chatContext').textContent=`${context.projectName}${context.title?' / '+context.title:''}`;
    selected=context.selected;
    if(identity!==context.projectId){identity=context.projectId;signature='';previews=new Set();lock(false);el('chatInput').value=draft.get(identity)||'';loadConfig();poll();}
  });
  toggle(localStorage.getItem('shapemove-chat-open')!=='0');
  setInterval(poll,1500);
})();
