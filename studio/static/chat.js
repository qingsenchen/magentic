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
  const toolNames = {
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
  };
  const drafts = new Map();
  const bridge = () => window.StudioAgentBridge;
  let projectId = null;
  let running = false;
  let polling = false;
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
      element("chatStatus").textContent = message;
    },
  });

  async function request(path, body) {
    const options =
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          };
    const response = await fetch(path, options);
    const value = await response.json();
    if (!response.ok) throw Error(window.StudioI18n.t(value.error || "") || window.StudioI18n.t("请求失败"));
    return value;
  }

  function renderModelInfo() {
    if (!config) return;
    const selectedLocal = localModelConfig?.bindings.text;
    if (selectedLocal) {
      const model = localModelConfig.models.find((m) => m.id === selectedLocal);
      element("chatModelInfo").textContent = model
        ? window.StudioI18n.t("{0} · 本机直接推理{1}", [model.name, model.configured ? "" : window.StudioI18n.t(" · 尚未配置")])
        : window.StudioI18n.t("所选本机模型未注册，请重新选择");
      element("chatSend").disabled = running || !model?.configured;
      return;
    }
    const choice =
      config.settings.roles[mentions.selection().agents[0]?.id || "planner"] ||
      config.settings.default;
    const provider = config.providers.find(
      (item) => item.id === choice?.provider_id && item.enabled,
    );
    const model = provider?.models.find(
      (item) => item.alias === choice?.model_alias,
    );
    element("chatModelInfo").textContent = model
      ? window.StudioI18n.t("{0} / {1} · 支持工具调用的模型", [provider.name, model.alias])
      : window.StudioI18n.t("尚未配置模型，点击“配置模型”选择默认模型");
    element("chatSend").disabled = running || !model;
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
    element("chatInput").disabled = value;
    references.setLocked(value);
    mentions.refresh();
    renderModelInfo();
  }

  function toolMarkup(event) {
    const { ok, name, result, error } = event.content;
    const output = JSON.stringify(ok ? result : { error }, null, 2);
    const waiting = ok && result?.status === "awaiting_confirmation";
    return `<details class="chat-tool ${ok ? "success" : "failure"}">
      <summary><span>${ok ? "✓" : "!"} ${escape(toolNames[name] || name)}</span>
      <span>${waiting ? window.StudioI18n.t("待你确认") : ok ? window.StudioI18n.t("已执行") : window.StudioI18n.t("未完成")}</span></summary><pre>${escape(output)}</pre></details>`;
  }

  function turnMarkup(run) {
    const cards = run.events
      .filter((event) => ["assistant", "tool_result", "agent_active"].includes(event.kind))
      .map((event) =>
        event.kind === "agent_active"
          ? `<div class="chat-agent-event"><span>${escape(window.StudioI18n.t(event.content.name))}</span>${(event.content.styles || []).map(style => `<small>${escape(window.StudioI18n.t(style))}</small>`).join("")}</div>`
          : event.kind === "assistant"
          ? `<div class="chat-assistant"><span class="chat-author">${escape(event.content.agent_name ? window.StudioI18n.t(event.content.agent_name) : "magentic")}</span>
           <div class="chat-prose">${window.StudioChatFormat.render(event.content.text)}</div></div>`
          : toolMarkup(event),
      )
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
    const ready = localModelConfig?.bindings.text || config?.settings.roles.planner || config?.settings.default;
    return `<div class="chat-welcome"><h3>${window.StudioI18n.html("从你的想法开始")}</h3>
      <p>${window.StudioI18n.html("告诉我你想做什么视频，或先一起整理素材。需要文稿、选片、剪辑和声音时，再打开相应工具。")}</p>
      ${config && !ready ? `<div class="chat-setup"><p>${window.StudioI18n.html("先连接一个 AI 模型，就能开始对话。可以使用 API，也可以选择本机模型。")}</p><button class="button primary small" data-setup-model>${window.StudioI18n.html("配置模型")}</button></div>` : ""}
      <button class="chat-example" data-message="${window.StudioI18n.html("我想做一个视频，请先帮我梳理想法，一次讨论一个问题。")}">${window.StudioI18n.html("一起梳理想法")}</button>
      <button class="chat-example" data-message="${window.StudioI18n.html("我有一份文稿，想先编辑它，再考虑镜头安排。")}">${window.StudioI18n.html("从一份文稿开始")}</button>
      <button class="chat-example" data-message="${window.StudioI18n.html("我有现成的视频素材，请帮我从整理和剪辑开始。")}">${window.StudioI18n.html("整理已有视频")}</button>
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
      messages.innerHTML = data.runs.length
        ? data.runs.map(turnMarkup).join("")
        : welcomeMarkup();
      if (wasNearBottom || !data.runs.length)
        messages.scrollTop = messages.scrollHeight;
    }
    lock(data.runs.some((run) => run.status === "running"));
    const active = data.runs.find(run => run.status === "running")?.events.filter(event => event.kind === "agent_active").at(-1)?.content;
    element("chatAgentStatus").textContent = active
      ? [active.name, ...(active.styles || [])].map(name => window.StudioI18n.t(name)).join(" · ")
      : window.StudioI18n.t("导演统筹 · 自动分工");
    element("chatActivity").textContent = running ? window.StudioI18n.t("正在工作…") : window.StudioI18n.t("准备就绪");
    element("chatActivity").classList.toggle("busy", running);
    element("chatStatus").textContent = running
      ? window.StudioI18n.t("AI 正在处理，项目编辑暂时锁定，可继续预览。")
      : window.StudioI18n.t("AI 可直接编辑项目；生成和导出会加入任务队列。");

    let preview = null;
    for (const run of data.runs) {
      for (const event of run.events) {
        const result = event.content;
        const requestKey = `${run.id}:${event.seq}`;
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

  async function poll() {
    if (!projectId || polling) return;
    polling = true;
    const target = projectId;
    try {
      const data = await request(`/api/projects/${target}/chat`);
      if (projectId !== target) return;
      const wasRunning = running;
      const oldSignature = signature;
      const preview = render(data);
      if ((wasRunning || running || preview) && oldSignature !== signature) {
        await bridge().sync(target, preview);
        if (preview) window.StudioWorkspaceLayout.openWorkspace("edit");
      }
    } catch (error) {
      element("chatStatus").textContent = error.message;
    } finally {
      polling = false;
    }
  }

  function toggle(open) {
    window.StudioChatLayout.toggle(open);
  }

  function fitInput() {
    const input = element("chatInput");
    input.style.height = "auto";
    input.style.height = `${Math.min(240, Math.max(100, input.scrollHeight))}px`;
    mentions.refresh();
    renderModelInfo();
  }

  window.addEventListener("production-idea", (event) => {
    if (running) return;
    toggle(true);
    renderModelInfo();
    element("chatInput").value = event.detail.message;
    fitInput();
    element("chatForm").requestSubmit();
  });

  async function send(event) {
    event.preventDefault();
    const text = element("chatInput").value.trim();
    if (running || !projectId || !text) return;
    const addressed = mentions.selection();
    if (addressed.agents.length > 1 || addressed.styles.length > 2) {
      element("chatStatus").textContent = window.StudioI18n.t("每条消息可指定一个专业智能体和最多两个风格顾问");
      return;
    }
    const target = projectId;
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
        references: references.payload(),
      });
      if (projectId === target) {
        element("chatInput").value = "";
        mentions.refresh();
        fitInput();
        drafts.delete(target);
        references.clear(target);
        await poll();
      }
    } catch (error) {
      lock(false);
      element("chatStatus").textContent = error.message;
    }
  }

  element("toggleChat").onclick = () => toggle(element("aiPanel").hidden);
  element("closeChat").onclick = () => toggle(false);
  element("chatModelConfig").onclick = () => element("headerModels").click();
  element("modelsDialog").addEventListener("close", loadConfig);
  window.addEventListener("local-models-changed", loadConfig);
  element("chatMessages").onclick = (event) => {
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
    fitInput();
    if (projectId) drafts.set(projectId, element("chatInput").value);
  };
  element("chatForm").onsubmit = send;
  window.addEventListener("workspace-state", (event) => {
    const context = event.detail;
    element("chatContext").textContent =
      `${context.projectName}${context.title ? " / " + context.title : ""}`;
    if (projectId !== context.projectId) {
      projectId = context.projectId;
      signature = "";
      seenPreviews = new Set();
      seenWorkspaceRequests = new Set();
      lastData = null;
      historyLoaded = false;
      references.setProject(projectId);
      lock(false);
      element("chatInput").value = drafts.get(projectId) || "";
      mentions.refresh();
      fitInput();
      loadConfig();
      poll();
    }
  });
  window.addEventListener("language-change", () => {
    signature = "";
    if(lastData)render(lastData);
    renderModelInfo();
  });
  // Workspace layout restores panel visibility before chat initialization.
  setInterval(poll, 1500);
})();
