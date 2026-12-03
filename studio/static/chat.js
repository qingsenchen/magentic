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
    get_project: "读取项目",
    rename_project: "重命名项目",
    add_scene: "添加分镜",
    update_scene: "修改分镜",
    duplicate_scene: "复制分镜",
    delete_scene: "删除分镜",
    reorder_scenes: "调整顺序",
    generate_scenes: "提交生成",
    export_video: "导出整片",
    list_jobs: "查看任务",
    cancel_job: "移除排队任务",
    preview_scene: "预览分镜",
    get_dialogue: "读取对白",
    add_dialogue: "添加对白",
    update_dialogue: "修改对白",
    delete_dialogue: "删除对白",
    generate_dialogue: "生成对白",
    propose_production: "准备制作方案",
    get_production: "读取制作进度",
  };
  const drafts = new Map();
  const bridge = () => window.StudioAgentBridge;
  let projectId = null;
  let running = false;
  let polling = false;
  let config = null,
    localModelConfig = null;
  let signature = "";
  let seenPreviews = new Set();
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
    if (!response.ok) throw Error(value.error || "请求失败");
    return value;
  }

  function renderModelInfo() {
    if (!config) return;
    const selectedLocal = localModelConfig?.bindings.text;
    if (selectedLocal) {
      const model = localModelConfig.models.find((m) => m.id === selectedLocal);
      element("chatModelInfo").textContent = model
        ? `${model.name} · 本机直接推理${model.configured ? "" : " · 尚未配置"}`
        : "所选本机模型未注册，请重新选择";
      element("chatSend").disabled = running || !model?.configured;
      return;
    }
    const choice =
      config.settings.roles[element("chatRole").value] ||
      config.settings.default;
    const provider = config.providers.find(
      (item) => item.id === choice?.provider_id && item.enabled,
    );
    const model = provider?.models.find(
      (item) => item.alias === choice?.model_alias,
    );
    element("chatModelInfo").textContent = model
      ? `${provider.name} / ${model.alias} · 支持工具调用的模型`
      : "尚未配置模型，点击“配置模型”选择默认模型";
    element("chatSend").disabled = running || !model;
  }

  async function loadConfig() {
    try {
      [config, localModelConfig] = await Promise.all([
        request("/api/model-providers"),
        request("/api/local-models"),
      ]);
      renderModelInfo();
    } catch (error) {
      element("chatModelInfo").textContent = error.message;
    }
  }

  function lock(value) {
    const changed = running !== value;
    running = value;
    if (changed) bridge()?.lock(value);
    element("chatRole").disabled = value;
    element("chatInput").disabled = value;
    references.setLocked(value);
    renderModelInfo();
  }

  function toolMarkup(event) {
    const { ok, name, result, error } = event.content;
    const output = JSON.stringify(ok ? result : { error }, null, 2);
    const waiting = ok && result?.status === "awaiting_confirmation";
    return `<details class="chat-tool ${ok ? "success" : "failure"}">
      <summary><span>${ok ? "✓" : "!"} ${escape(toolNames[name] || name)}</span>
      <span>${waiting ? "待你确认" : ok ? "已执行" : "未完成"}</span></summary><pre>${escape(output)}</pre></details>`;
  }

  function turnMarkup(run) {
    const cards = run.events
      .filter((event) => ["assistant", "tool_result"].includes(event.kind))
      .map((event) =>
        event.kind === "assistant"
          ? `<div class="chat-assistant"><span class="chat-author">✦ SHAPEMOVE</span>
           <div class="chat-prose">${window.StudioChatFormat.render(event.content.text)}</div></div>`
          : toolMarkup(event),
      )
      .join("");
    const status =
      run.events.filter((event) => event.kind === "status").at(-1)?.content
        .text || "正在准备…";
    const attached = (run.references || [])
      .map((ref) => window.StudioReferences.markup(ref))
      .join("");
    return `<section class="chat-turn">
      <div class="chat-user">${attached ? `<div class="chat-sent-references">${attached}</div>` : ""}
        <span>${escape(run.user_text)}</span></div>
      <div class="chat-model-label">${escape(run.model_label)}</div>${cards}
      ${run.status === "running" ? `<div class="chat-thinking"><i></i>${escape(status)}</div>` : ""}
      ${run.error ? `<div class="chat-error">${escape(run.error)}</div>` : ""}</section>`;
  }

  function welcomeMarkup() {
    return `<div class="chat-welcome"><div class="ai-orbit">✦</div><h3>一个想法，开始一部短片</h3>
      <p>告诉我一个想法，我会补全故事起伏、伏笔与镜头语言。先确认方案，再为你制作。也可以拖入片段，继续精修。</p>
      <button class="chat-example" data-message="先阅读当前项目，给我分镜改进建议，不要开始生成。">分析当前分镜 ↗</button>
      <button class="chat-example" data-message="新增一个5秒的收尾镜头，先只创建分镜，不生成视频。">添加一个收尾镜头 ↗</button>
      <div class="chat-plugin-note">插件驱动 · 项目工具已连接</div></div>`;
  }

  function render(data) {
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
    element("chatActivity").textContent = running ? "正在工作…" : "准备就绪";
    element("chatActivity").classList.toggle("busy", running);
    element("chatStatus").textContent = running
      ? "AI 正在处理，项目编辑暂时锁定，可继续预览。"
      : "AI 可直接编辑项目；生成和导出会加入任务队列。";

    let preview = null;
    for (const run of data.runs) {
      for (const event of run.events) {
        const result = event.content;
        if (
          event.kind === "tool_result" &&
          result.ok &&
          result.result?.preview_scene_id &&
          !seenPreviews.has(event.seq)
        ) {
          seenPreviews.add(event.seq);
          preview = result.result.preview_scene_id;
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
  }

  window.addEventListener("production-idea", (event) => {
    if (running) return;
    toggle(true);
    element("chatRole").value = "planner";
    renderModelInfo();
    element("chatInput").value = event.detail.message;
    fitInput();
    element("chatForm").requestSubmit();
  });

  async function send(event) {
    event.preventDefault();
    const text = element("chatInput").value.trim();
    if (running || !projectId || !text) return;
    const target = projectId;
    try {
      element("chatSend").disabled = true;
      const context = await bridge().prepare();
      if (projectId !== target) throw Error("项目已切换，请在当前项目重新发送");
      lock(true);
      await request(`/api/projects/${target}/chat`, {
        message: text,
        role: element("chatRole").value,
        revision: context.revision,
        selected_scene: context.selected_scene,
        references: references.payload(),
      });
      if (projectId === target) {
        element("chatInput").value = "";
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
  element("chatRole").onchange = renderModelInfo;
  element("chatMessages").onclick = (event) => {
    const button = event.target.closest("[data-message]");
    if (button) {
      element("chatInput").value = button.dataset.message;
      fitInput();
      element("chatInput").focus();
    }
  };
  element("chatInput").onkeydown = (event) => {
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
      references.setProject(projectId);
      lock(false);
      element("chatInput").value = drafts.get(projectId) || "";
      fitInput();
      loadConfig();
      poll();
    }
  });
  // Workspace layout restores panel visibility before chat initialization.
  setInterval(poll, 1500);
})();
