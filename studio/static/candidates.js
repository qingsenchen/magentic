"use strict";

/** Preview state is local to this dialog; only adoption writes the project. */
(() => {
  const el = (id) => document.getElementById(id);
  const dialog = el("candidatesDialog");
  const dock = el("candidateDock");
  const inlineNodes = [...dialog.children].slice(2);
  let inline = false;
  let sceneId = null,
    projectId = null,
    signature = "",
    writing = false;
  const bridge = () => window.StudioAgentBridge;
  const context = () => bridge().referenceContext();
  const scene = () => context().project?.scenes.find((s) => s.id === sceneId);
  const takes = () => scene()?.candidates || [];
  const label = (take) =>
    `V${take.version}${take.id === scene()?.media_id ? window.StudioI18n.t(" · 已采用") : ""}`;
  const players = () => [el("candidatePlayerA"), el("candidatePlayerB")];

  function loadSlot(slot) {
    const take = takes().find((t) => t.id === el(`candidate${slot}`).value);
    const player = el(`candidatePlayer${slot}`);
    player.hidden = !take;
    if (!take) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      el(`candidateMeta${slot}`).textContent = window.StudioI18n.t("暂无候选");
      return;
    }
    const url = `/media/${take.id}`;
    if (player.getAttribute("src") !== url) {
      player.src = url;
      player.poster = `${url}/thumb`;
    }
    el(`candidateMeta${slot}`).textContent =
      window.StudioI18n.t("{0} · {1} 秒 · {2}", [label(take), take.duration.toFixed(2), take.kind === "import" ? window.StudioI18n.t("导入素材") : window.StudioI18n.t("种子 {0} · {1} 步", [take.seed, take.steps ?? window.StudioI18n.t("未知")])]);
  }

  function render() {
    const current = scene();
    if (!current || context().projectId !== projectId) {
      if (dialog.open) dialog.close();
      if (inline) {
        el("candidateList").replaceChildren();
        el("candidatesSummary").textContent = window.StudioI18n.t("先在故事中添加镜头");
        players().forEach((p) => {
          p.pause();
          p.removeAttribute("src");
          p.load();
          p.hidden = true;
        });
        el("generateCandidate").disabled = true;
      }
      return;
    }
    const values = takes();
    const busy = jobs.some(
      (j) =>
        j.project_id === projectId &&
        j.scene_id === sceneId &&
        ["queued", "running"].includes(j.status),
    );
    el("candidatesTitle").textContent = current.title;
    el("candidatesSummary").textContent =
      window.StudioI18n.t("{0} 个候选{1}", [values.length, busy ? window.StudioI18n.t(" · 新候选生成中") : ""]);
    el("generateCandidate").disabled =
      busy || writing || bridge().isLocked() || !current.prompt.trim();
    const next = JSON.stringify([
      values,
      current.media_id,
      writing,
      bridge().isLocked(),
    ]);
    if (next === signature) return;
    signature = next;
    for (const slot of ["A", "B"]) {
      const select = el(`candidate${slot}`),
        previous = select.value;
      select.replaceChildren(
        ...values.map((take) => new Option(label(take), take.id)),
      );
      select.disabled = !values.length;
      const fallback =
        slot === "A" ? current.media_id || values[0]?.id : values.at(-1)?.id;
      select.value = values.some((t) => t.id === previous)
        ? previous
        : fallback || "";
      loadSlot(slot);
    }
    el("candidateList").innerHTML =
      values
        .slice()
        .reverse()
        .map((take) => {
          const adopted = take.id === current.media_id;
          return `<article class="candidate-card ${adopted ? "adopted" : ""}"><img src="/media/${take.id}/thumb" alt="" loading="lazy"><div class="candidate-details"><strong>${label(take)}</strong><p>${take.kind === "import" ? window.StudioI18n.t("导入素材") : window.StudioI18n.t("种子 {0} · {1} 步", [escapeHTML(take.seed), take.steps ?? window.StudioI18n.t("未知")])}${take.created ? ` · ${new Date(take.created * 1000).toLocaleString(window.StudioI18n.locale)}` : ""}</p>${take.model?`<p>${escapeHTML(take.model.name)} · ${escapeHTML(take.model.source)}</p>`:""}<details><summary>${window.StudioI18n.html("生成描述")}</summary><p>${escapeHTML(take.kind === "import" ? window.StudioI18n.t("本地导入视频") : take.prompt)}</p></details><div class="candidate-actions"><button class="button small" data-candidate-slot="A" data-take="${take.id}">${window.StudioI18n.html("放入 A")}</button><button class="button small" data-candidate-slot="B" data-take="${take.id}">${window.StudioI18n.html("放入 B")}</button><button class="button small ${adopted ? "" : "primary"}" data-adopt="${take.id}" ${adopted || writing || bridge().isLocked() ? "disabled" : ""}>${adopted ? window.StudioI18n.t("已采用") : window.StudioI18n.t("采用到时间线")}</button><a class="text-link" href="/media/${take.id}?download=1">${window.StudioI18n.html("下载")}</a></div></div></article>`;
        })
        .join("") ||
      `<p class="field-hint">${window.StudioI18n.html("这个镜头还没有素材。点击「再生成一个候选」开始。")}</p>`;
    el("playCandidates").disabled = !values.length;
  }

  el("openCandidates").onclick = () => {
    const current = context();
    if (!current.selected) return;
    sceneId = current.selected;
    projectId = current.projectId;
    signature = "";
    // Reset both slots so reopening starts with the adopted and newest takes.
    for (const slot of ["A", "B"]) el(`candidate${slot}`).replaceChildren();
    el("candidateNotice").textContent = "";
    if (!inline) dialog.showModal();
    render();
  };
  for (const slot of ["A", "B"])
    el(`candidate${slot}`).onchange = () => loadSlot(slot);
  el("candidateList").onclick = async (event) => {
    const slot = event.target.closest("[data-candidate-slot]");
    if (slot) {
      el(`candidate${slot.dataset.candidateSlot}`).value = slot.dataset.take;
      loadSlot(slot.dataset.candidateSlot);
      return;
    }
    const button = event.target.closest("[data-adopt]");
    if (!button || writing) return;
    writing = true;
    render();
    try {
      if (bridge().isLocked()) throw Error(window.StudioI18n.t("AI 正在处理，请稍后采用"));
      const prepared = await bridge().prepare();
      if (prepared.project_id !== projectId)
        throw Error(window.StudioI18n.t("项目已切换，请重新打开候选库"));
      await api(`/api/projects/${projectId}/scenes/${sceneId}/adopt`, {
        media_id: button.dataset.adopt,
        revision: prepared.revision,
      });
      await bridge().sync(projectId, sceneId);
      el("candidateNotice").textContent =
        window.StudioI18n.t("已采用到时间线。有效裁切已保留，生成描述不变。");
    } catch (error) {
      el("candidateNotice").textContent = error.message;
    } finally {
      writing = false;
      signature = "";
      render();
    }
  };
  el("generateCandidate").onclick = async () => {
    try {
      await bridge().generateCandidate(sceneId);
      render();
    } catch (error) {
      el("candidateNotice").textContent = error.message;
    }
  };
  el("playCandidates").onclick = async () => {
    const active = players().filter((p) => p.getAttribute("src"));
    active.forEach((p) => {
      p.currentTime = 0;
    });
    const result = await Promise.allSettled(active.map((p) => p.play()));
    if (result.some((r) => r.status === "rejected"))
      el("candidateNotice").textContent =
        window.StudioI18n.t("视频尚在加载，可在播放器中点击播放。");
  };
  el("pauseCandidates").onclick = () => players().forEach((p) => p.pause());
  el("candidateSeek").oninput = () =>
    players().forEach((p) => {
      p.pause();
      if (Number.isFinite(p.duration))
        p.currentTime = (p.duration * Number(el("candidateSeek").value)) / 100;
    });
  dialog.addEventListener("close", () => players().forEach((p) => p.pause()));
  window.addEventListener("workspace-state", () => {
    const current = context();
    const selected = current.project?.scenes.find(
      (s) => s.id === current.selected,
    );
    el("openCandidates").disabled = !selected;
    el("openCandidates").textContent =
      window.StudioI18n.t("候选与对比 · {0}", [selected?.candidates?.length || 0]);
    if (inline) {
      sceneId = current.selected;
      projectId = current.projectId;
    }
    if (dialog.open || inline) render();
  });
  window.addEventListener("language-change", () => {signature="";render();});
  function setMode(mode) {
    const next = mode === "generate";
    if (next === inline) return;
    players().forEach((p) => p.pause());
    if (dialog.open) dialog.close();
    inline = next;
    for (const node of inlineNodes) (inline ? dock : dialog).append(node);
    signature = "";
    if (inline) {
      const current = context();
      sceneId = current.selected;
      projectId = current.projectId;
      if (sceneId) render();
    }
  }
  window.StudioCandidates = {
    setMode,
    open: () => el("openCandidates").click(),
  };
})();
