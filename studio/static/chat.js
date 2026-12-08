"use strict";

/** Chat orchestration: model selection, session polling and workspace sync.
 * Drag/drop and reference drafts live in references.js; editing stays in app.js.
 */
(() => {
  const element = (id) => document.getElementById(id);
  const escape = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  const defaultRole = () => bridge().referenceContext().project?.project_type === "image" ? "art" : "planner";
  const toolNames = {
    get get_image_document() {return window.StudioI18n.t("读取画布");},
    get update_image_layer() {return window.StudioI18n.t("修改图层");},
    get add_image_text() {return window.StudioI18n.t("添加文字");},
    get set_image_canvas() {return window.StudioI18n.t("修改画布");},
    get delete_image_layer() {return window.StudioI18n.t("删除图层");},
    get prepare_image_edit() {return window.StudioI18n.t("准备图像编辑");},
    get open_workspace() { return window.StudioI18n.t("打开工作区"); },
    get handoff_agent() { return window.StudioI18n.t("智能体交接"); },
    get get_project() { return window.StudioI18n.t("读取项目"); },
    get rename_project() { return window.StudioI18n.t("重命名项目"); },
    get add_scene() { return window.StudioI18n.t("添加分镜"); },
    get update_scene() { return window.StudioI18n.t("修改分镜"); },
    get duplicate_scene() { return window.StudioI18n.t("复制分镜"); },
    get delete_scene() { return window.StudioI18n.t("删除分镜"); },
    get reorder_scenes() { return window.StudioI18n.t("调整顺序"); },
    get generate_scenes() { return window.StudioI18n.t("提交生成"); },
    get export_video() { return window.StudioI18n.t("导出整片"); },
    get list_jobs() { return window.StudioI18n.t("查看任务"); },
    get cancel_job() { return window.StudioI18n.t("移除排队任务"); },
    get preview_scene() { return window.StudioI18n.t("预览分镜"); },
    get get_dialogue() { return window.StudioI18n.t("读取对白"); },
    get add_dialogue() { return window.StudioI18n.t("添加对白"); },
    get update_dialogue() { return window.StudioI18n.t("修改对白"); },
    get delete_dialogue() { return window.StudioI18n.t("删除对白"); },
    get generate_dialogue() { return window.StudioI18n.t("生成对白"); },
    get propose_production() { return window.StudioI18n.t("准备制作方案"); },
    get get_production() { return window.StudioI18n.t("读取制作进度"); },
    get request_user_input() { return window.StudioI18n.t("选择处理方式"); },
  };
  const drafts = new Map();
  const bridge = () => window.StudioAgentBridge;
  let projectId = null;
  let running = false, posting = false;
  let editorFocus = null, chatError = '';
  function reportChatError(message) {
    chatError = message;
    element("chatStatus").textContent = message;
  }
  let polling = false;
  let eventStream = null, streamConnected = false, streamQueue = Promise.resolve();
  let config = null,
    localModelConfig = null;
  let signature = "", lastData = null;
  let seenPreviews = new Set();
  let seenWorkspaceRequests = new Set();
  let historyLoaded = false;
  const mentions = window.StudioAgentMentions.mount(element("chatInput"), { onChange: renderModelInfo });
  const references = window.StudioReferences.mount({
    getWorkspace: () => bridge().referenceContext(),
    setDragging: (value) => bridge().referenceDrag(value),
    openChat: () => toggle(true),
    reportError: (message) => {
      reportChatError(message);
    },
  });
  const imageTask = element("imageChatTask");
  window.StudioChat = {open: () => toggle(true), references: () => references.payload()};
  element("chatImageTask").onclick = () => window.StudioImageEditor?.openTask();

  async function request(path, body, method = "POST") {
    const options =
      body === undefined
        ? {}
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          };
    const response = await fetch(path, options);
    const value = await response.json();
    if (!response.ok) throw Error(window.StudioI18n.t(value.error || "") || window.StudioI18n.t("请求失败"));
    return value;
  }

  function availableChatModel() {
    for (const provider of config?.providers || []) {
      const models=provider.models.filter(item=>item.kind!=="image");
      if (!provider.enabled || !models.length) continue;
      const model = models.find(item => !item.is_reasoning) || models[0];
      return {provider, model};
    }
    return null;
  }

  function renderModelInfo() {
    if (!config) return;
    const selectedLocal = localModelConfig?.bindings.text;
    if (selectedLocal) {
      const model = localModelConfig.models.find((m) => m.id === selectedLocal);
      element("chatModelInfo").textContent = model
        ? window.StudioI18n.t("{0} · 本机直接推理{1}", [model.name, model.configured ? "" : window.StudioI18n.t(" · 尚未配置")])
        : window.StudioI18n.t("所选本机模型未注册，请重新选择");
      element("chatSend").disabled = !projectId || running || posting || !model?.configured || !element("chatInput").value.trim();
      return;
    }
    const choice =
      config.settings.roles[mentions.selection().agents[0]?.id || defaultRole()] ||
      config.settings.default;
    const provider = config.providers.find(
      (item) => item.id === choice?.provider_id && item.enabled,
    );
    const model = provider?.models.find(
      (item) => item.alias === choice?.model_alias && item.kind!=="image",
    );
    element("chatModelInfo").textContent = model
      ? `${provider.name} / ${model.alias}`
      : availableChatModel()
        ? window.StudioI18n.t("供应商已保存，请选择对话模型")
        : window.StudioI18n.t("尚未配置模型，点击“配置模型”选择默认模型");
    element("chatSend").disabled = !projectId || running || posting || !model || !element("chatInput").value.trim();
  }

  async function loadConfig() {
    try {
      [config, localModelConfig] = await Promise.all([
        request("/api/model-providers"),
        request("/api/local-models"),
      ]);
      renderModelInfo();
      if (lastData && !lastData.runs.length) { signature = ""; render(lastData); }
    } catch (error) {
      element("chatModelInfo").textContent = error.message;
    }
  }

  function lock(value) {
    const changed = running !== value;
    running = value;
    if (changed) bridge()?.lock(value);
    // Keep the next draft editable while the current turn runs.
    element("chatContextChoice").disabled = value;
    references.setLocked(value);
    mentions.refresh();
    renderModelInfo();
  }

  function toolMarkup(event) {
    const { ok, name, result, error } = event.content;
    const output = JSON.stringify(ok ? result : { error }, null, 2);
    const waiting = ok && result?.status === "awaiting_confirmation";
    if (waiting && result.approval_id) {
      return `<div class="chat-approval-slot" data-approval-slot="${escape(result.approval_id)}"></div>`;
    }
    if (ok && result?.image_edit_request) {
      return `<button type="button" class="button small" data-image-request="${escape(JSON.stringify(result.image_edit_request))}">${window.StudioI18n.html("查看图像任务")}</button>`;
    }
    return `<details class="chat-tool ${ok ? "success" : "failure"}">
      <summary><span>${ok ? "✓" : "!"} ${escape(toolNames[name] || name)}</span>
      <span>${waiting ? window.StudioI18n.t("待你确认") : ok ? window.StudioI18n.t("已执行") : window.StudioI18n.t("未完成")}</span></summary><pre>${escape(output)}</pre></details>`;
  }

  function turnMarkup(run) {
    let speaker = run.agent_role || "planner";
    const cards = run.events
      .filter((event) => ["assistant", "tool_result", "agent_active"].includes(event.kind))
      .map((event) => {
        if (event.kind === "agent_active") {
          const nextSpeaker = event.content.agent_id || speaker;
          const changed = nextSpeaker !== speaker;
          speaker = nextSpeaker;
          if (!changed) return "";
        }
        return (
        event.kind === "agent_active"
          ? `<div class="chat-agent-event">${window.StudioAgentAvatars.markup(speaker)}<span>${escape(window.StudioI18n.t(event.content.name))}</span>${(event.content.styles || []).map(style => `<small>${escape(window.StudioI18n.t(style))}</small>`).join("")}</div>`
          : event.kind === "assistant"
          ? `<div class="chat-assistant"><div class="chat-speaker">${window.StudioAgentAvatars.markup(event.content.agent_id || speaker)}<span class="chat-author">${escape(event.content.agent_name ? window.StudioI18n.t(event.content.agent_name) : "magentic")}</span></div>
           <div class="chat-prose ${event.content.streaming ? 'streaming' : ''}">${window.StudioChatFormat.render(event.content.text)}</div></div>`
          : toolMarkup(event)
        );
      })
      .join("");
    const status =
      run.events.filter((event) => event.kind === "status").at(-1)?.content
        .text || window.StudioI18n.t("正在准备…");
    const attached = (run.references || [])
      .map((ref) => window.StudioReferences.markup(ref))
      .join("");
    return `<section class="chat-turn">
      <div class="chat-user">${attached ? `<div class="chat-sent-references">${attached}</div>` : ""}
        <span>${escape(run.user_text)}</span></div>
      <div class="chat-model-label">${escape(run.model_label)}</div>${cards}
      ${run.status === "running" ? `<div class="chat-thinking"><i></i>${escape(window.StudioI18n.t(status))}</div>` : ""}
      ${run.error ? `<div class="chat-error">${escape(run.error)}</div>` : ""}</section>`;
  }

  function welcomeMarkup() {
    const ready = localModelConfig?.bindings.text || config?.settings.roles[defaultRole()] || config?.settings.default;
    const suggestion = availableChatModel();
    const image=bridge().referenceContext().project?.project_type === "image";
    return `<div class="chat-welcome">${image ? "" : `<h3>${window.StudioI18n.html("AI 对话")}</h3>`}
      ${config && !ready ? `<div class="chat-setup"><p>${suggestion ? window.StudioI18n.html("{0} 已保存，选择为对话模型即可开始。",[escape(suggestion.provider.name)]) : window.StudioI18n.html("未配置对话模型")}</p>${suggestion ? `<button class="button primary small" data-use-provider="${escape(suggestion.provider.id)}" data-use-alias="${escape(suggestion.model.alias)}">${window.StudioI18n.html("使用 {0}",[escape(suggestion.model.model_name)])}</button>` : `<button class="button primary small" data-setup-model>${window.StudioI18n.html("配置模型")}</button>`}</div>` : ""}
      ${image ? "" : `<button class="chat-example" data-message="${window.StudioI18n.html("我想做一个视频，请先帮我梳理想法，一次讨论一个问题。")}">${window.StudioI18n.html("新建视频")}</button>
      <button class="chat-example" data-message="${window.StudioI18n.html("我有一份文稿，想先编辑它，再考虑镜头安排。")}">${window.StudioI18n.html("编辑文稿")}</button>
      <button class="chat-example" data-message="${window.StudioI18n.html("我有现成的视频素材，请帮我从整理和剪辑开始。")}">${window.StudioI18n.html("整理素材")}</button>`}
      </div>`;
  }

  function render(data) {
    const initial = !historyLoaded;
    historyLoaded = true;
    lastData = data;
    const messages = element("chatMessages");
    const wasNearBottom =
      messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
    const key = JSON.stringify(data);
    if (key !== signature) {
      signature = key;
      const scrollTop = messages.scrollTop;
      const focused = messages.contains(document.activeElement) ? document.activeElement : null;
      imageTask.remove();
      messages.innerHTML = data.runs.length
        ? data.runs.map(turnMarkup).join("")
        : welcomeMarkup();
      messages.append(imageTask);
      window.StudioProduction.reconcile(data.runs.some(run => run.status === "running"));
      if (focused?.isConnected) focused.focus({preventScroll:true});
      if (!data.runs.length) messages.scrollTop = 0;
      else if (wasNearBottom) messages.scrollTop = messages.scrollHeight;
      else messages.scrollTop = scrollTop;
      updateScrollControl();
    }
    lock(data.runs.some((run) => run.status === "running"));
    element("chatStatus").textContent = chatError;

    let preview = null;
    for (const run of data.runs) {
      for (const event of run.events) {
        const result = event.content;
        const requestKey = `${run.id}:${event.seq}`;
        if(event.kind === "tool_result" && result.ok && result.result?.image_edit_request && !seenWorkspaceRequests.has(requestKey)) {
          seenWorkspaceRequests.add(requestKey);
          if(!initial)window.StudioImageEditor?.review(projectId,result.result.image_edit_request,run.references);
        }
        if (event.kind === "tool_result" && result.ok && result.result?.workspace_request && !seenWorkspaceRequests.has(requestKey)) {
          seenWorkspaceRequests.add(requestKey);
          if (!initial) window.StudioWorkspaceLayout.openWorkspace(result.result.workspace_request);
        }
        if (
          event.kind === "tool_result" &&
          result.ok &&
          result.result?.preview_scene_id &&
          !seenPreviews.has(event.seq)
        ) {
          seenPreviews.add(event.seq);
          if (!initial) preview = result.result.preview_scene_id;
        }
      }
    }
    return preview;
  }

  async function receive(data,target) {
    if(projectId!==target)return;
    const wasRunning=running;
    const tools=value=>(value?.runs||[]).reduce((n,run)=>n+run.events.filter(event=>event.kind==='tool_result').length,0);
    const toolChanged=tools(data)!==tools(lastData);
    const preview=render(data);
    if(toolChanged || (wasRunning&&!running) || preview){await bridge().sync(target,preview);if(preview)window.StudioWorkspaceLayout.openWorkspace('edit');}
  }
  function startStream(target) {
    eventStream?.close();streamConnected=false;
    if(!window.EventSource)return;
    const source=new EventSource(`/api/projects/${target}/chat/stream`);eventStream=source;
    source.onopen=()=>{if(eventStream===source)streamConnected=true;};
    source.onerror=()=>{if(eventStream===source)streamConnected=false;};
    source.onmessage=event=>{
      streamQueue=streamQueue.catch(()=>{}).then(async()=>{
        if(projectId!==target||eventStream!==source)return;
        try{await receive(JSON.parse(event.data),target);}catch(error){reportChatError(error.message);}
      });
    };
  }
  async function poll() {
    if (!projectId || polling || streamConnected) return;
    polling = true;
    const target = projectId;
    try {
      const data = await request(`/api/projects/${target}/chat`);
      await receive(data,target);
    } catch (error) {
      reportChatError(error.message);
    } finally {
      polling = false;
    }
  }

  function toggle(open) {
    window.StudioChatLayout.toggle(open);
    if (open) requestAnimationFrame(() => { element("chatInput").focus(); fitInput(); });
    else if (editorFocus?.isConnected && editorFocus.getClientRects().length) editorFocus.focus({preventScroll: true});
  }

  function fitInput() {
    const input = element("chatInput");
    input.style.height = "auto";
    input.style.height = `${Math.min(200, Math.max(56, input.scrollHeight))}px`;
    mentions.refresh();
    renderModelInfo();
  }

  async function send(event) {
    event.preventDefault();
    const draft = element("chatInput").value;
    const text = draft.trim();
    if (running || posting || !projectId || !text || element("chatSend").disabled) return;
    const addressed = mentions.selection();
    if (addressed.agents.length > 1 || addressed.styles.length > 2) {
      reportChatError(window.StudioI18n.t("每条消息可指定一个专业智能体和最多两个风格顾问"));
      return;
    }
    const target = projectId;
    posting = true;
    reportChatError('');
    try {
      element("chatSend").disabled = true;
      const context = await bridge().prepare();
      if (projectId !== target) throw Error(window.StudioI18n.t("项目已切换，请在当前项目重新发送"));
      lock(true);
      await request(`/api/projects/${target}/chat`, {
        message: text,
        agent_id: addressed.agents[0]?.id || null,
        styles: addressed.styles.map(item => item.id),
        revision: context.revision,
        selected_scene: context.selected_scene,
        image_revision: context.image_revision,
        selected_layer: context.selected_layer,
        references: references.payload(),
      });
      if (projectId === target) {
        if (element("chatInput").value === draft) element("chatInput").value = "";
        mentions.refresh();
        fitInput();
        if (element("chatInput").value) drafts.set(target, element("chatInput").value);
        else drafts.delete(target);
        references.clear(target);
        await poll();
      }
    } catch (error) {
      lock(false);
      reportChatError(error.message);
    } finally {
      posting = false;
      renderModelInfo();
    }
  }

  function updateScrollControl() {
    const messages = element("chatMessages");
    element("chatLatest").hidden = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
  }
  element("chatMessages").addEventListener("scroll", updateScrollControl);
  element("chatLatest").onclick = () => {
    const messages = element("chatMessages");
    messages.scrollTo({top: messages.scrollHeight, behavior: "smooth"});
  };
  element("chatContextChoice").onchange = event => {
    let kind = event.target.value;
    event.target.value = "";
    if (!kind) return;
    const context = bridge().referenceContext();
    try {
      if(kind === "scene" && context.project?.project_type === "image")kind="image_layer";
      references.add({kind, id: kind === "project" ? context.projectId : kind === "image_layer" ? context.image?.selected : context.selected, project_id: context.projectId});
    } catch (error) { reportChatError(error.message); }
  };
  document.addEventListener("focusin", event => {
    if (!element("aiPanel").contains(event.target) && !event.target.closest("dialog,.studio-select-menu") && event.target.matches("input,textarea,[contenteditable=true]")) editorFocus = event.target;
  });
  document.addEventListener("keydown", event => {
    if (event.isComposing || event.repeat || document.querySelector("dialog[open]") || !(event.metaKey || event.ctrlKey)) return;
    if (event.altKey && event.code === "KeyB") {
      event.preventDefault(); toggle(element("aiPanel").hidden);
    } else if (event.shiftKey && !event.altKey && event.code === "KeyL") {
      event.preventDefault(); toggle(true);
    }
  });
  element("closeChat").title = window.StudioI18n.t("收起 AI 助手") + " · ⌘/Ctrl+Alt+B";
  element("toggleChat").onclick = () => toggle(element("aiPanel").hidden);
  element("closeChat").onclick = () => toggle(false);
  window.addEventListener("chat-error",event=>reportChatError(event.detail));
  element("modelsDialog").addEventListener("close", loadConfig);
  window.addEventListener("local-models-changed", loadConfig);
  window.addEventListener("model-providers-changed", loadConfig);
  element("chatMessages").onclick = async (event) => {
    const imageRequest=event.target.closest("[data-image-request]");
    if(imageRequest){
      const run=lastData?.runs.find(run=>run.events.some(e=>e.content?.result?.image_edit_request&&JSON.stringify(e.content.result.image_edit_request)===imageRequest.dataset.imageRequest));
      window.StudioImageEditor?.review(projectId,JSON.parse(imageRequest.dataset.imageRequest),run?.references);
      return;
    }
    const use = event.target.closest("[data-use-provider]");
    if (use) {
      use.disabled = true;
      try {
        await request('/api/agent-models', {default:{provider_id:use.dataset.useProvider,model_alias:use.dataset.useAlias},roles:config.settings.roles}, 'PUT');
        await loadConfig();
        element("chatInput").focus();
      } catch (error) { reportChatError(error.message); use.disabled = false; }
      return;
    }
    if (event.target.closest("[data-setup-model]")) { element("headerModels").click(); return; }
    const button = event.target.closest("[data-message]");
    if (button) {
      element("chatInput").value = button.dataset.message;
      fitInput();
      element("chatInput").focus();
    }
  };
  element("chatInput").onkeydown = (event) => {
    if (event.defaultPrevented) return;
    if (!element("agentMentionMenu").hidden && !event.isComposing && ["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      element("chatForm").requestSubmit();
    }
  };
  element("chatInput").oninput = () => {
    reportChatError('');
    fitInput();
    if (projectId) drafts.set(projectId, element("chatInput").value);
  };
  element("chatForm").onsubmit = send;
  window.addEventListener('chat-submit-choice', async event => {
    const {projectId: target, text} = event.detail;
    const retainAnswer = () => {
      const draft = target === projectId ? element('chatInput').value : drafts.get(target);
      const value = [draft, text].filter(Boolean).join('\n');
      drafts.set(target, value);
      if (target === projectId) { element('chatInput').value = value; fitInput(); }
    };
    if (target !== projectId || posting || running) { retainAnswer(); return; }
    posting = true;
    reportChatError('');
    renderModelInfo();
    let submitted = false;
    try {
      const context = await bridge().prepare();
      if (target !== projectId) { retainAnswer(); return; }
      await request(`/api/projects/${target}/chat`, {message:text, revision:context.revision, selected_scene:context.selected_scene,image_revision:context.image_revision,selected_layer:context.selected_layer});
      submitted = true;
      if (target === projectId) { lock(true); await poll(); }
    } catch (error) {
      if (!submitted) retainAnswer();
      if (target === projectId) reportChatError(error.message);
    } finally { posting = false; renderModelInfo(); }
  });
  window.addEventListener("chat-draft", event => {
    if (event.detail.projectId !== projectId) return;
    const input = element("chatInput");
    input.value = input.value.trim() ? `${input.value}\n${event.detail.text}` : event.detail.text;
    input.dispatchEvent(new Event("input", {bubbles:true}));
    toggle(true);
  });
  window.addEventListener("workspace-state", (event) => {
    const context = event.detail;
    element("chatImageTask").hidden=context.projectType!=="image";
    if(context.projectType!=="image")imageTask.hidden=true;
    const choice=element("chatContextChoice").querySelector('[value="scene"]');
    choice.dataset.i18n=context.projectType==="image"?"当前图层":"当前分镜";
    choice.textContent=window.StudioI18n.t(choice.dataset.i18n);
    element("chatContext").textContent =
      `${context.projectName}${context.title ? " / " + context.title : ""}`;
    if (projectId !== context.projectId) {
      const initialDraft = !projectId ? element("chatInput").value : "";
      projectId = context.projectId;
      signature = "";
      seenPreviews = new Set();
      seenWorkspaceRequests = new Set();
      lastData = null;
      historyLoaded = false;
      references.setProject(projectId);
      lock(false);
      element("chatInput").value = drafts.get(projectId) || initialDraft || "";
      mentions.refresh();
      fitInput();
      loadConfig();
      startStream(projectId);
      poll();
    }
  });
  window.addEventListener("language-change", () => {
    signature = "";
    if(lastData)render(lastData);
    renderModelInfo();
    element("closeChat").title = window.StudioI18n.t("收起 AI 助手") + " · ⌘/Ctrl+Alt+B";
  });
  // Workspace layout restores panel visibility before chat initialization.
  setInterval(poll, 1500);
})();
