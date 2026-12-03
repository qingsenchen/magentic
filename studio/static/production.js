"use strict";

/** Human checkpoints for the production plugin. No model or media execution here. */
(() => {
  const el = (id) => document.getElementById(id);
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
  const labels = {
    get generating() { return window.StudioI18n.t("正在生成素材"); },
    get review() { return window.StudioI18n.t("等待成片检查"); },
    get exporting() { return window.StudioI18n.t("正在导出"); },
    get complete() { return window.StudioI18n.t("成片已完成"); },
    get failed() { return window.StudioI18n.t("制作遇到问题"); },
    get cancelled() { return window.StudioI18n.t("本次制作已取消"); },
  };
  let projectId = null;
  let data = null;
  let selectedCard = null;
  let polling = false;
  let deciding = false;
  let signature = "";

  async function request(path, body) {
    const response = await fetch(
      path,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    const value = await response.json();
    if (!response.ok) throw Error(window.StudioI18n.t(value.error || "") || window.StudioI18n.t("请求失败"));
    return value;
  }

  function paint() {
    if (!data) return;
    const production = data.production;
    const pending = data.approvals.filter((card) => card.status === "pending");
    el("productionStatus").hidden = !production;
    if (production) {
      el("productionStatus").innerHTML =
        `<strong>${escape(labels[production.status] || production.status)}</strong><span>${escape(production.error || production.plan.title)}</span>${production.status === "complete" && production.export_job ? `<a href="/media/${escape(production.export_job)}?download=1">${window.StudioI18n.html("下载成片 ↓")}</a>` : ""}`;
    }
    el("approvalCards").innerHTML = pending
      .map(
        (card) =>
          `<article class="approval-card"><div><span class="approval-dot"></span><strong>${escape(window.StudioI18n.t(card.title))}</strong></div><p>${card.kind === "plan" ? window.StudioI18n.html("{0} · {1} 个镜头", [escape(card.payload.title), card.payload.shots.length]) : escape(window.StudioI18n.t(card.payload.detail || card.payload.message || ""))}</p><div class="approval-actions"><button class="button small" data-approval-reject="${card.id}" ${deciding ? "disabled" : ""}>${window.StudioI18n.html("取消")}</button><button class="button primary small" data-approval-open="${card.id}">${card.kind === "plan" ? window.StudioI18n.t("查看并修改方案") : window.StudioI18n.t("查看并确认")}</button></div></article>`,
      )
      .join("");
  }

  async function poll() {
    if (!projectId || polling || deciding) return;
    polling = true;
    const target = projectId;
    try {
      const next = await request(`/api/projects/${target}/production`);
      if (target !== projectId) return;
      const key = JSON.stringify(next);
      data = next;
      if (key !== signature) {
        signature = key;
        paint();
      }
    } catch (error) {
      el("productionStatus").hidden = false;
      el("productionStatus").textContent = error.message;
    } finally {
      polling = false;
    }
  }

  function field(name, label, value, multiline = true) {
    return `<div class="field"><label>${escape(label)}${multiline ? `<textarea data-plan-field="${name}" rows="3">${escape(value)}</textarea>` : `<input data-plan-field="${name}" maxlength="80" value="${escape(value)}">`}</label></div>`;
  }

  function shotFields(shot, index) {
    const t = window.StudioI18n;
    return `<details class="plan-shot" data-shot="${index}">
      <summary>${escape(shot.title)}</summary>
      <div class="plan-shot-fields">
        ${field("title", t.t("名称"), shot.title, false)}
        ${field("prompt", t.t("描述"), shot.prompt)}
        <details class="plan-shot-options"><summary>${t.html("更多属性")}</summary>
          ${field("camera", t.t("镜头语言"), shot.camera || "")}
          ${field("purpose", t.t("镜头用途"), shot.purpose || "")}
          ${field("dialogue", t.t("对白"), shot.dialogue || "")}
        </details>
      </div>
    </details>`;
  }

  function planReview(plan) {
    const t = window.StudioI18n;
    const spoken = plan.shots.filter(shot => shot.dialogue).length;
    const voices = data.voices.map(voice => `<option value="${escape(voice.id)}">${escape(voice.name)}</option>`).join("");
    // Show actual data and optional properties, without prescribing creative steps.
    return `<div class="plan-overview">
        ${field("title", t.t("名称"), plan.title, false)}
        ${field("summary", t.t("说明"), plan.summary)}
      </div>
      <div id="planScriptEditor"></div>
      <details class="plan-section" id="planShotDetails"><summary>${t.html("镜头")}<span>${plan.shots.length}</span></summary>
        <div id="planShots">${plan.shots.map(shotFields).join("")}</div>
      </details>
      <section class="plan-confirmation">
        <div class="field"><label for="planMode">${t.html("应用方式")}</label>
          <select id="planMode"><option value="replace" ${plan.mode === "replace" ? "selected" : ""}>${t.html("替换当前时间线（历史素材保留）")}</option><option value="append" ${plan.mode === "append" ? "selected" : ""}>${t.html("追加到当前时间线")}</option></select>
        </div>
        <div class="field" id="planVoiceField" ${spoken ? "" : "hidden"}><label for="planVoice">${t.html("对白参考音色")}</label>
          <select id="planVoice"><option value="">${t.html("不选择")}</option>${voices}</select>
        </div>
        <p id="planImpact">${spoken ? t.html("生成 {0} 个视频片段、{1} 段对白。", [plan.shots.length, spoken]) : t.html("生成 {0} 个视频片段。", [plan.shots.length])}</p>
        <div class="plan-decision-buttons">
          <button class="button" data-request-rewrite>${t.html("与助手讨论")}</button>
          <button class="button" data-plan-apply>${t.html("应用")}</button>
          <button class="button primary" data-plan-start>${t.html("应用并生成")}</button>
        </div>
      </section><p id="planError" class="workflow-error" role="status"></p>`;
  }

  function open(card) {
    selectedCard = card;
    el("approvalTitle").textContent = card.kind === "plan" ? window.StudioI18n.t("方案") : window.StudioI18n.t(card.title);
    if (card.kind === "plan") {
      el("planContent").innerHTML = planReview(card.payload);
      const script = window.StudioMarkdownEditor.mount(el("planScriptEditor"), { value: card.payload.story?.markdown || "" });
      script.input.dataset.planField = "story.markdown";
    } else {
      el("planContent").innerHTML =
        `<p>${escape(window.StudioI18n.t(card.payload.detail || card.payload.message || ""))}</p>${card.payload.items ? `<ul>${card.payload.items.map((title) => `<li>${escape(title)}</li>`).join("")}</ul>` : ""}<div class="plan-decision-buttons"><button class="button" data-close-review>${window.StudioI18n.html("取消")}</button><button class="button primary" data-action-approve>${window.StudioI18n.html("确认执行")}</button></div><p id="planError" class="workflow-error" role="status"></p>`;
    }
    el("planDialog").showModal();
  }

  function readPlan() {
    const root = el("planContent");
    const read = (node, key) =>
      node.querySelector(`[data-plan-field="${key}"]`).value.trim();
    return {
      title: read(root, "title"),
      summary: read(root, "summary"),
      mode: el("planMode").value,
      story: { markdown: root.querySelector('[data-plan-field="story.markdown"]').value },
      shots: [...root.querySelectorAll("[data-shot]")].map((node) =>
        Object.fromEntries(
          ["title", "purpose", "prompt", "camera", "dialogue"].map((key) => [
            key,
            read(node, key),
          ]),
        ),
      ),
    };
  }

  async function decide(card, decision, extra = {}) {
    if (deciding) return;
    deciding = true;
    // Disable the review controls until the server acknowledges the one-time decision.
    el("planContent")
      .querySelectorAll("button")
      .forEach((button) => {
        button.disabled = true;
      });
    try {
      const context = await window.StudioAgentBridge.prepare();
      if (context.project_id !== card.project_id)
        throw Error(window.StudioI18n.t("项目已切换，请重新打开确认事项"));
      await request(`/api/projects/${card.project_id}/approvals/${card.id}`, {
        decision,
        revision: context.revision,
        ...extra,
      });
      if (el("planDialog").open) el("planDialog").close();
      await window.StudioAgentBridge.sync(card.project_id);
    } catch (error) {
      if (el("planDialog").open) el("planError").textContent = error.message;
      else {
        el("productionStatus").hidden = false;
        el("productionStatus").textContent = error.message;
      }
    } finally {
      deciding = false;
      el("planContent")
        .querySelectorAll("button")
        .forEach((button) => {
          button.disabled = false;
        });
      await poll();
    }
  }

  el("approvalCards").onclick = (event) => {
    const review = event.target.closest("[data-approval-open]");
    const cancel = event.target.closest("[data-approval-reject]");
    const card = data?.approvals.find(
      (item) =>
        item.id ===
        (review?.dataset.approvalOpen || cancel?.dataset.approvalReject),
    );
    if (!card) return;
    if (review) open(card);
    else decide(card, "reject");
  };
  el("planContent").onclick = (event) => {
    if (event.target.closest("[data-close-review]")) el("planDialog").close();
    if (event.target.closest("[data-request-rewrite]")) {
      el("planDialog").close();
      el("chatInput").value =
        window.StudioI18n.t("请修改「{0}」制作方案：", [selectedCard.payload.title]);
      window.StudioWorkspaceLayout.toggle(true);
      el("chatInput").focus();
    }
    if (event.target.closest("[data-plan-apply],[data-plan-start]")) {
      decide(selectedCard, "approve", {
        plan: readPlan(),
        execute: !!event.target.closest("[data-plan-start]"),
        voice_id: el("planVoice").value || null,
      });
    }
    if (event.target.closest("[data-action-approve]"))
      decide(selectedCard, "approve");
  };
  function updatePlanFields() {
    const plan = readPlan();
    el("planContent").querySelectorAll("[data-shot]").forEach((node, index) => {
      node.querySelector("summary").textContent = plan.shots[index].title;
    });
    const spoken = plan.shots.filter(item => item.dialogue).length;
    el("planVoiceField").hidden = !spoken;
    el("planImpact").textContent = spoken
      ? window.StudioI18n.t("生成 {0} 个视频片段、{1} 段对白。", [plan.shots.length, spoken])
      : window.StudioI18n.t("生成 {0} 个视频片段。", [plan.shots.length]);
  }
  el("planContent").oninput = (event) => {
    if (["dialogue", "title"].includes(event.target.dataset.planField)) updatePlanFields();
  };
  window.addEventListener("workspace-state", (event) => {
    if (projectId !== event.detail.projectId) {
      projectId = event.detail.projectId;
      signature = "";
      data = null;
      selectedCard = null;
      if (el("planDialog").open) el("planDialog").close();
      el("approvalCards").innerHTML = "";
      el("productionStatus").hidden = true;
      poll();
    }
  });
  window.addEventListener("language-change", () => {
    if(data)paint();
    if (selectedCard && el("planDialog").open) {
      const expanded = [...el("planContent").querySelectorAll("details")].map(node => node.open);
      window.StudioI18n.preserve(el("planContent"), () => {
        open(selectedCard);
        el("planContent").querySelectorAll("details").forEach((node, index) => { node.open = expanded[index]; });
      });
      if (selectedCard.kind === "plan") updatePlanFields();
    }
  });
  setInterval(poll, 1800);
})();
