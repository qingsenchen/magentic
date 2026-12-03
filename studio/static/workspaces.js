"use strict";

/** Task views coordinate existing modules through bridges, never own media jobs. */
(() => {
  const el = (id) => document.getElementById(id);
  const layout = window.StudioWorkspaceLayout;
  const bridge = window.StudioAgentBridge;
  let mode = layout.getMode(),
    source = null,
    storySignature = "",
    mediaSignature = "";
  const context = () => bridge.referenceContext();
  const escape = escapeHTML;
  const storyFields = {
    get summary() { return window.StudioI18n.t("故事概述"); },
    get hook() { return window.StudioI18n.t("开场钩子"); },
    get setup() { return window.StudioI18n.t("伏笔"); },
    get twist() { return window.StudioI18n.t("反转"); },
    get payoff() { return window.StudioI18n.t("回收与落点"); },
  };
  const descriptions = {
    get create() { return window.StudioI18n.t("故事结构 · 镜头意图"); },
    get generate() { return window.StudioI18n.t("生成候选 · 对比选片"); },
    get edit() { return window.StudioI18n.t("素材浏览 · 剪辑成片"); },
    get sound() { return window.StudioI18n.t("对白 · 原声 · 音量与时序"); },
  };
  el("storyStructure").innerHTML = Object.entries(storyFields)
    .map(
      ([key, label]) =>
        `<label class="story-field ${key === "summary" ? "story-summary" : ""}" data-story-kind="${key}"><span>${label}</span><textarea data-story-field="${key}" maxlength="2000" placeholder="${label}…"></textarea></label>`,
    )
    .join("");
  el("storyStructure").oninput = (event) => {
    const key = event.target.dataset.storyField;
    if (key) bridge.editStory({ [key]: event.target.value });
  };
  el("storyIdea").onclick = () => el("openIdea").click();
  el("storyAddShot").onclick = () => el("addScene").click();
  el("storyLibraryTab").onclick = () => layout.setLibraryTab("story");
  el("mediaLibraryTab").onclick = () => layout.setLibraryTab("media");
  el("navScenes").onclick = () => {
    layout.setLibraryTab("story");
    el("sceneList").scrollIntoView({ block: "nearest" });
  };
  el("generationRecipe").onclick = () =>
    window.dispatchEvent(new Event("workspace-inspector"));
  el("toggleCutShot").onclick = async () => {
    const { project, selected } = context();
    if (!selected) return;
    try {
      await bridge.includeShot(
        selected,
        !project.timeline_order.includes(selected),
      );
    } catch (error) {
      toast(error.message, true);
    }
  };

  function closeSource() {
    source = null;
    el("sourcePlayer").pause();
    applyView();
  }
  el("returnCut").onclick = closeSource;
  function previewSource(shot, take) {
    bridge.selectScene(shot.id);
    source = {
      projectId: context().projectId,
      sceneId: shot.id,
      mediaId: take.id,
    };
    el("sourceTitle").textContent = `${shot.title} · V${take.version}`;
    el("sourceMeta").textContent =
      window.StudioI18n.t("{0} 秒 · {1}", [take.duration.toFixed(2), take.id === shot.media_id ? window.StudioI18n.t("已采用") : window.StudioI18n.t("候选素材，预览不改剪辑")]);
    el("sourcePlayer").src = `/media/${take.id}`;
    el("sourcePlayer").poster = `/media/${take.id}/thumb`;
    el("player").pause();
    el("sourceAdopt").disabled = bridge.isLocked();
    applyView();
  }
  el("sourceAdopt").onclick = async () => {
    if (!source) return;
    const target = { ...source };
    try {
      if (bridge.isLocked()) throw Error(window.StudioI18n.t("AI 正在处理，请稍后采用"));
      const prepared = await bridge.prepare();
      if (prepared.project_id !== target.projectId) throw Error(window.StudioI18n.t("项目已切换"));
      await api(
        `/api/projects/${target.projectId}/scenes/${target.sceneId}/adopt`,
        { media_id: target.mediaId, revision: prepared.revision },
      );
      await bridge.sync(target.projectId, target.sceneId);
      el("sourceMeta").textContent = window.StudioI18n.t("已采用到时间线");
    } catch (error) {
      toast(error.message, true);
    }
  };
  el("sourceCompare").onclick = () => window.StudioCandidates.open();
  function applyView() {
    document.body.dataset.workmode = mode;
    el("workspaceDescription").textContent = descriptions[mode];
    el("storyWorkspace").hidden = mode !== "create";
    el("generationWorkspace").hidden = mode !== "generate";
    const showSource = !!source && ["edit", "sound"].includes(mode);
    el("sourceWorkspace").hidden = !showSource;
    document
      .querySelector(".workspace")
      .classList.toggle("source-preview", showSource);
    window.StudioCandidates.setMode(mode);
    const tab = layout.getState().libraryTab;
    el("sceneList").hidden = tab !== "story";
    el("mediaLibrary").hidden = tab !== "media";
    el("storyLibraryTab").classList.toggle("selected", tab === "story");
    el("mediaLibraryTab").classList.toggle("selected", tab === "media");
    window.StudioAssets?.applyLibrary();
    el("libraryHint").textContent =
      tab === "story" ? window.StudioI18n.t("叙事镜头 · 不随剪辑重排") : window.StudioI18n.t("全部候选 · 预览后采用");
  }
  function render() {
    const { project, selected } = context();
    if (!project) return;
    if (
      source &&
      (source.projectId !== project.id || source.sceneId !== selected)
    )
      closeSource();
    const shot = project.scenes.find((s) => s.id === selected);
    el("generationTitle").textContent = shot
      ? window.StudioI18n.t("{0} · 候选选片", [shot.title])
      : window.StudioI18n.t("先创建一个镜头");
    const inCut = project.timeline_order.includes(selected);
    const cutLabel = window.StudioI18n.t(inCut ? "移出剪辑" : "加入剪辑");
    el("toggleCutShot").title = cutLabel;
    el("toggleCutShot").setAttribute("aria-label", cutLabel);
    el("toggleCutShot").querySelector("use").setAttribute("href", inCut ? "#i-unlink" : "#i-plus");
    el("toggleCutShot").disabled = !shot || bridge.isLocked();
    el("sourceAdopt").disabled = bridge.isLocked() || !source;
    for (const [key] of Object.entries(storyFields)) {
      const input = el("storyStructure").querySelector(
        `[data-story-field="${key}"]`,
      );
      if (document.activeElement !== input)
        input.value = project.story?.[key] || "";
      input.disabled = bridge.isLocked();
    }
    const signature = JSON.stringify([
      project.id,
      project.scenes.map((s) => [
        s.id,
        s.title,
        s.prompt,
        s.chapter,
        s.camera,
        s.purpose,
        s.candidates?.length,
      ]),
      selected,
      bridge.isLocked(),
    ]);
    if (
      signature !== storySignature &&
      !el("storyBoard").contains(document.activeElement)
    ) {
      storySignature = signature;
      el("storyBoard").innerHTML =
        project.scenes
          .map(
            (s, index) =>
              `<article class="story-shot ${s.id === selected ? "selected" : ""}" data-story-shot="${s.id}"><button class="story-shot-heading" data-select-shot="${s.id}" data-scene="${s.id}" draggable="true"><span>${String(index + 1).padStart(2, "0")}</span><strong>${escape(s.title)}</strong><small>${window.StudioI18n.html("{0} 候选", [s.candidates?.length || 0])}</small></button><label>${window.StudioI18n.html("场景 / 章节")}<input data-shot-field="chapter" value="${escape(s.chapter || "")}" aria-label="${window.StudioI18n.html("场景或章节")}" maxlength="100" placeholder="${window.StudioI18n.html("例如：第一幕 · 雨夜街角")}" ${bridge.isLocked() ? "disabled" : ""}></label><p>${escape(s.prompt || window.StudioI18n.t("尚未填写画面描述"))}</p><label>${window.StudioI18n.html("叙事作用")}<textarea data-shot-field="purpose" maxlength="1000" placeholder="${window.StudioI18n.html("这一镜埋下什么线索、推动什么变化？")}" ${bridge.isLocked() ? "disabled" : ""}>${escape(s.purpose || "")}</textarea></label><label>${window.StudioI18n.html("镜头语言")}<textarea data-shot-field="camera" maxlength="1000" placeholder="${window.StudioI18n.html("景别、机位、运镜、构图…")}" ${bridge.isLocked() ? "disabled" : ""}>${escape(s.camera || "")}</textarea></label><div class="story-shot-actions"><button class="button small" data-shot-properties="${s.id}">${window.StudioI18n.html("画面描述与参数")}</button><button class="button small" data-shot-generate="${s.id}">${window.StudioI18n.html("进入选片 →")}</button></div></article>`,
          )
          .join("") ||
        `<div class="workspace-empty">${window.StudioI18n.html("创建方案，或添加第一个镜头。")}</div>`;
    }
    renderMedia();
    applyView();
  }
  el("storyBoard").oninput = (event) => {
    const key = event.target.dataset.shotField;
    const card = event.target.closest("[data-story-shot]");
    if (key && card)
      bridge.editShot(card.dataset.storyShot, { [key]: event.target.value });
  };
  el("storyBoard").onclick = (event) => {
    const button = event.target.closest(
      "[data-select-shot],[data-shot-properties],[data-shot-generate]",
    );
    if (!button) return;
    const id =
      button.dataset.selectShot ||
      button.dataset.shotProperties ||
      button.dataset.shotGenerate;
    bridge.selectScene(id);
    if (button.dataset.shotProperties)
      window.dispatchEvent(new Event("workspace-inspector"));
    if (button.dataset.shotGenerate) layout.setMode("generate");
  };
  function renderMedia() {
    const { project } = context();
    if (!project) return;
    const query = el("mediaSearch").value.trim().toLowerCase(),
      adopted = el("onlyAdopted").checked;
    const signature = JSON.stringify([
      project.id,
      project.scenes.map((s) => [s.id, s.title, s.media_id, s.candidates]),
      query,
      adopted,
    ]);
    if (signature === mediaSignature) return;
    mediaSignature = signature;
    el("mediaLibraryItems").innerHTML =
      project.scenes
        .map((shot) => {
          const takes = (shot.candidates || []).filter(
            (t) =>
              (!adopted || t.id === shot.media_id) &&
              `${shot.title} ${t.prompt}`.toLowerCase().includes(query),
          );
          return takes.length
            ? `<section class="media-group"><h3>${escape(shot.title)}</h3>${takes.map((t) => `<button class="media-item" data-media-shot="${shot.id}" data-media-id="${t.id}"><img src="/media/${t.id}/thumb" alt="" loading="lazy"><span><strong>V${t.version} ${t.id === shot.media_id ? window.StudioI18n.t("· 已采用") : ""}</strong><small>${t.duration.toFixed(2)}s · ${t.kind === "import" ? window.StudioI18n.t("导入") : window.StudioI18n.t("生成")}</small></span><span>▷</span></button>`).join("")}</section>`
            : "";
        })
        .join("") ||
      `<div class="workspace-empty">${window.StudioI18n.html("暂无匹配素材")}<br>${window.StudioI18n.html("在生成工作区制作候选，或导入视频。")}</div>`;
  }
  el("mediaSearch").oninput = renderMedia;
  el("onlyAdopted").onchange = renderMedia;
  el("mediaLibraryItems").onclick = (event) => {
    const item = event.target.closest("[data-media-id]");
    if (!item) return;
    const shot = context().project.scenes.find(
        (s) => s.id === item.dataset.mediaShot,
      ),
      take = shot?.candidates.find((t) => t.id === item.dataset.mediaId);
    if (!take) return;
    if (!["edit", "sound"].includes(mode)) layout.setMode("edit");
    previewSource(shot, take);
  };
  window.addEventListener("workspace-layout", (event) => {
    if (event.detail.mode !== mode) {
      el("sourcePlayer").pause();
      el("player").pause();
      source = null;
      mode = event.detail.mode;
    }
    applyView();
  });
  window.addEventListener("language-change", () => {
    storySignature = mediaSignature = "";
    for (const [key, label] of Object.entries(storyFields)) {
      const input = el("storyStructure").querySelector(`[data-story-field="${key}"]`);
      input.previousElementSibling.textContent = label;
      input.placeholder = label + "…";
    }
    render();
    if(source) {
      const shot=context().project.scenes.find(s=>s.id===source.sceneId);
      const take=shot?.candidates.find(t=>t.id===source.mediaId);
      if(take) el("sourceTitle").textContent=`${shot.title} · V${take.version}`;
      if(take) el("sourceMeta").textContent=window.StudioI18n.t("{0} 秒 · {1}", [take.duration.toFixed(2), take.id===shot.media_id ? window.StudioI18n.t("已采用") : window.StudioI18n.t("候选素材，预览不改剪辑")]);
    }
  });
  window.addEventListener("workspace-state", render);
  el("timeline").addEventListener("click", closeSource);
  el("playSequence").addEventListener("click", closeSource);
  applyView();
  if (context().project) render();
})();
