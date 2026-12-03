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
    `V${take.version}${take.id === scene()?.media_id ? " · 已采用" : ""}`;
  const players = () => [el("candidatePlayerA"), el("candidatePlayerB")];

  function loadSlot(slot) {
    const take = takes().find((t) => t.id === el(`candidate${slot}`).value);
    const player = el(`candidatePlayer${slot}`);
    player.hidden = !take;
    if (!take) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      el(`candidateMeta${slot}`).textContent = "暂无候选";
      return;
    }
    const url = `/media/${take.id}`;
    if (player.getAttribute("src") !== url) {
      player.src = url;
      player.poster = `${url}/thumb`;
    }
    el(`candidateMeta${slot}`).textContent =
      `${label(take)} · ${take.duration.toFixed(2)} 秒 · ${take.kind === "import" ? "导入素材" : `种子 ${take.seed} · ${take.steps ?? "未知"} 步`}`;
  }

  function render() {
    const current = scene();
    if (!current || context().projectId !== projectId) {
      if (dialog.open) dialog.close();
      if (inline) {
        el("candidateList").replaceChildren();
        el("candidatesSummary").textContent = "先在故事中添加镜头";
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
      `${values.length} 个候选${busy ? " · 新候选生成中" : ""}`;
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
          return `<article class="candidate-card ${adopted ? "adopted" : ""}"><img src="/media/${take.id}/thumb" alt="" loading="lazy"><div class="candidate-details"><strong>${label(take)}</strong><p>${take.kind === "import" ? "导入素材" : `种子 ${escapeHTML(take.seed)} · ${take.steps ?? "未知"} 步`}${take.created ? ` · ${new Date(take.created * 1000).toLocaleString("zh-CN")}` : ""}</p><details><summary>生成描述</summary><p>${escapeHTML(take.kind === "import" ? "本地导入视频" : take.prompt)}</p></details><div class="candidate-actions"><button class="button small" data-candidate-slot="A" data-take="${take.id}">放入 A</button><button class="button small" data-candidate-slot="B" data-take="${take.id}">放入 B</button><button class="button small ${adopted ? "" : "primary"}" data-adopt="${take.id}" ${adopted || writing || bridge().isLocked() ? "disabled" : ""}>${adopted ? "已采用" : "采用到时间线"}</button><a class="text-link" href="/media/${take.id}?download=1">下载</a></div></div></article>`;
        })
        .join("") ||
      '<p class="field-hint">这个镜头还没有素材。点击「再生成一个候选」开始。</p>';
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
      if (bridge().isLocked()) throw Error("AI 正在处理，请稍后采用");
      const prepared = await bridge().prepare();
      if (prepared.project_id !== projectId)
        throw Error("项目已切换，请重新打开候选库");
      await api(`/api/projects/${projectId}/scenes/${sceneId}/adopt`, {
        media_id: button.dataset.adopt,
        revision: prepared.revision,
      });
      await bridge().sync(projectId, sceneId);
      el("candidateNotice").textContent =
        "已采用到时间线。有效裁切已保留，生成描述不变。";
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
        "视频尚在加载，可在播放器中点击播放。";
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
      `候选与对比 · ${selected?.candidates?.length || 0}`;
    if (inline) {
      sceneId = current.selected;
      projectId = current.projectId;
    }
    if (dialog.open || inline) render();
  });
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
