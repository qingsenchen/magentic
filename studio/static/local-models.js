"use strict";

/** Operator manifests are read-only in the browser; actions use registered IDs. */
(() => {
  const el = (id) => document.getElementById(id),
    esc = escapeHTML;
  const kinds = {
    get text() { return window.StudioI18n.t("文本 / Agent"); },
    get image() { return window.StudioI18n.t("图片 / 定帧"); },
    get video() { return window.StudioI18n.t("视频"); },
    get speech() { return window.StudioI18n.t("语音"); },
  };
  const states = {
    get starting() { return window.StudioI18n.t("启动中"); },
    get running() { return window.StudioI18n.t("运行中 / 等待资源"); },
    get stopping() { return window.StudioI18n.t("正在停止"); },
    get complete() { return window.StudioI18n.t("已完成"); },
    get failed() { return window.StudioI18n.t("失败"); },
    get cancelled() { return window.StudioI18n.t("已停止"); },
  };
  let data,
    timer,
    busy = false;
  async function refresh() {
    data = await api("/api/local-models");
    el("localModelList").innerHTML = Object.entries(kinds)
      .map(([kind, label]) => {
        const models = data.models.filter((m) => m.kind === kind);
        return `<section class="local-model-group"><h3>${label}</h3><label>${window.StudioI18n.html("默认运行后端")}<select data-local-kind="${kind}"><option value="">${kind === "text" ? window.StudioI18n.t("使用已配置的文本 API") : kind === "image" ? window.StudioI18n.t("尚未选择本机图片模型") : window.StudioI18n.t("使用启动时配置的后端")}</option>${models.map((m) => `<option value="${m.id}" ${data.bindings[kind] === m.id ? "selected" : ""} ${!m.configured && data.bindings[kind] !== m.id ? "disabled" : ""}>${esc(m.name)}${!m.configured ? window.StudioI18n.t(" · 尚未配置") : ""}</option>`).join("")}${data.bindings[kind] && !models.some((m) => m.id === data.bindings[kind]) ? `<option selected value="${esc(data.bindings[kind])}">${window.StudioI18n.html("已选择模型未注册")}</option>` : ""}</select></label>${models.map((m) => `<article class="local-model-card"><div><strong>${esc(m.name)}</strong><small>${esc(m.engine)} · ${esc(m.capabilities.join(" / "))}</small><p>${esc(window.StudioI18n.t(m.message || ""))}</p>${m.engine === "minimax_h3" ? `<p class="field-hint">${window.StudioI18n.html("直接调用 comfy 底层模型库；无需 ComfyUI 服务或节点工作流。")}</p>` : ""}<p class="field-hint">${m.check ? (m.check.status === "complete" ? window.StudioI18n.t("依赖入口检查通过；不代表权重完整或真实推理成功") : window.StudioI18n.t("环境检查：{0}", [esc(m.check.error || states[m.check.status])])) : window.StudioI18n.t("尚未检查推理环境")}${m.latest_run?.operation === "infer" ? window.StudioI18n.t(" · 最近推理：{0}", [states[m.latest_run.status]]) : ""}</p></div><button class="button small" data-check-model="${m.id}" ${!m.configured ? "disabled" : ""}>${window.StudioI18n.html("检查环境")}</button></article>`).join("") || `<p class="field-hint">${window.StudioI18n.html("尚未注册该类型。由管理员通过启动参数 --local-models 指定模型清单；界面不执行任意脚本。")}</p>`}</section>`;
      })
      .join("");
    el("localModelRuns").innerHTML =
      data.runs
        .slice(0, 20)
        .map(
          (r) =>
            `<article class="local-run"><div><strong>${esc(data.models.find((m) => m.id === r.model_id)?.name || r.model_id)}</strong><small>${r.operation === "check" ? window.StudioI18n.t("环境检查") : window.StudioI18n.t("直接推理")} · ${states[r.status]} · ${new Date(r.created * 1000).toLocaleString(window.StudioI18n.locale)}</small>${window.StudioI18n.t(r.error || "") ? `<p>${esc(window.StudioI18n.t(r.error || ""))}</p>` : ""}</div><button class="button small" data-local-log="${r.id}">${window.StudioI18n.html("日志")}</button>${["starting", "running"].includes(r.status) ? `<button class="button small" data-stop-local="${r.id}">${window.StudioI18n.html("停止并释放")}</button>` : ""}</article>`,
        )
        .join("") ||
      `<p class="field-hint">${window.StudioI18n.html("暂无运行记录。模型在收到任务时加载。")}</p>`;
  }
  async function action(fn) {
    if (busy) return;
    busy = true;
    el("localModelMessage").textContent = "";
    try {
      await fn();
      await refresh();
    } catch (e) {
      el("localModelMessage").textContent = e.message;
    } finally {
      busy = false;
    }
  }
  async function open() {
    await refresh();
    el("localModelsDialog").showModal();
    clearInterval(timer);
    timer = setInterval(() => {
      if (!busy)
        refresh().catch((e) => {
          el("localModelMessage").textContent = e.message;
        });
    }, 2500);
  }
  el("openLocalModels").onclick = () =>
    open().catch((e) => toast(e.message, true));
  el("closeLocalModels").onclick = () => el("localModelsDialog").close();
  el("localModelsDialog").addEventListener("close", () => clearInterval(timer));
  el("localModelList").onchange = (event) => {
    const kind = event.target.dataset.localKind;
    if (!kind) return;
    action(async () => {
      if (window.StudioAgentBridge.isLocked())
        throw Error(window.StudioI18n.t("请等待 AI 完成后切换模型"));
      await window.StudioAgentBridge.prepare();
      await api("/api/local-models/bind", {
        kind,
        model_id: event.target.value || null,
      });
      window.dispatchEvent(new Event("local-models-changed"));
      await window.StudioAgentBridge.sync(
        window.StudioAgentBridge.referenceContext().projectId,
      );
    });
  };
  el("localModelList").onclick = (event) => {
    const button = event.target.closest("[data-check-model]");
    if (button)
      action(() =>
        api("/api/local-models/check", { model_id: button.dataset.checkModel }),
      );
  };
  el("localModelRuns").onclick = (event) => {
    const stop = event.target.closest("[data-stop-local]"),
      log = event.target.closest("[data-local-log]");
    if (stop)
      action(() =>
        api(`/api/local-models/runs/${stop.dataset.stopLocal}/stop`, {}),
      );
    if (log)
      action(async () => {
        const value = await api(
          `/api/local-models/runs/${log.dataset.localLog}/log`,
        );
        el("localModelLog").hidden = false;
        el("localModelLog").textContent =
          value.text +
          (value.check_result ? "\n" + value.check_result.message : "");
      });
  };
  el("generateAssetImage").onclick = async () => {
    try {
      await window.StudioAgentBridge.prepare();
      data = await api("/api/local-models");
      if (!data.bindings.image)
        throw Error(window.StudioI18n.t("请在模型配置 → 本机直接推理中选择图片模型"));
      const ctx = window.StudioAgentBridge.referenceContext();
      el("localImagePrompt").value =
        ctx.project.scenes.find((s) => s.id === ctx.selected)?.prompt || "";
      el("localImageError").textContent = "";
      el("localImageDialog").showModal();
    } catch (e) {
      toast(e.message, true);
    }
  };
  el("closeLocalImage").onclick = () => el("localImageDialog").close();
  el("localImageForm").onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      if (window.StudioAgentBridge.isLocked())
        throw Error(window.StudioI18n.t("AI 正在处理，请稍后生成"));
      const prepared = await window.StudioAgentBridge.prepare();
      await api(`/api/projects/${prepared.project_id}/images/generate`, {
        revision: prepared.revision,
        scene_id: prepared.selected_scene,
        prompt: el("localImagePrompt").value,
        seed: el("localImageSeed").value,
        steps: Number(el("localImageSteps").value),
      });
      el("localImageDialog").close();
      el("assetsDialog").close();
      toast(window.StudioI18n.t("定帧已排队，完成后在素材库检查并确认"));
    } catch (e) {
      el("localImageError").textContent = e.message;
    } finally {
      busy = false;
    }
  };
  window.addEventListener("language-change", () => {if(el("localModelsDialog").open)refresh().catch(e=>toast(e.message,true));});
  window.StudioLocalModels = { open };
})();
