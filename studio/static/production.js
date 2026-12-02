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
    generating: "正在生成素材",
    review: "等待成片检查",
    exporting: "正在导出",
    complete: "成片已完成",
    failed: "制作遇到问题",
    cancelled: "本次制作已取消",
  };
  const storyLabels = {
    hook: "开场 · 用什么吸引观众",
    setup: "伏笔 · 先埋下的线索",
    twist: "转折 · 如何改变理解",
    payoff: "回收 · 结尾如何回应",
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
    if (!response.ok) throw Error(value.error || "请求失败");
    return value;
  }

  function paint() {
    if (!data) return;
    const production = data.production;
    const pending = data.approvals.filter((card) => card.status === "pending");
    el("productionStatus").hidden = !production;
    if (production) {
      el("productionStatus").innerHTML =
        `<strong>${escape(labels[production.status] || production.status)}</strong><span>${escape(production.error || production.plan.title)}</span>${production.status === "complete" && production.export_job ? `<a href="/media/${escape(production.export_job)}?download=1">下载成片 ↓</a>` : ""}`;
    }
    el("approvalCards").innerHTML = pending
      .map(
        (card) =>
          `<article class="approval-card"><div><span class="approval-dot"></span><strong>${escape(card.title)}</strong></div><p>${card.kind === "plan" ? `${escape(card.payload.title)} · ${card.payload.shots.length} 镜 / ${card.payload.shots.length * 5} 秒` : escape(card.payload.detail || card.payload.message || "")}</p><div class="approval-actions"><button class="button small" data-approval-reject="${card.id}" ${deciding ? "disabled" : ""}>取消</button><button class="button primary small" data-approval-open="${card.id}">${card.kind === "plan" ? "查看并修改方案" : "查看并确认"}</button></div></article>`,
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

  function open(card) {
    selectedCard = card;
    if (card.kind === "plan") {
      const plan = card.payload;
      const voices = data.voices
        .map(
          (voice) =>
            `<option value="${voice.id}">${escape(voice.name)}</option>`,
        )
        .join("");
      el("planContent").innerHTML =
        `<div class="plan-overview">${field("title", "影片名称", plan.title, false)}${field("summary", "创作方向与默认安排", plan.summary)}</div><h3>故事如何抓住观众</h3><div class="story-structure">${Object.entries(
          storyLabels,
        )
          .map(([key, label]) =>
            field("story." + key, label, plan.story?.[key] || ""),
          )
          .join(
            "",
          )}</div><h3>逐镜检查 · 每镜生成 5 秒</h3><div id="planShots">${plan.shots.map((shot, index) => `<section class="plan-shot" data-shot="${index}"><h4>镜头 ${String(index + 1).padStart(2, "0")} <span>${index * 5}–${(index + 1) * 5}s</span></h4>${field("title", "这一镜的名称", shot.title, false)}${field("purpose", "为什么拍这一镜 · 线索与情绪", shot.purpose || "")}${field("prompt", "观众会看到、听到什么", shot.prompt)}${field("camera", "怎么拍 · 景别、构图、运镜", shot.camera || "")}${field("dialogue", "对白或旁白 · 无需则留空", shot.dialogue || "")}</section>`).join("")}</div><section class="plan-confirmation"><h3>确认后如何制作</h3><div class="field"><label for="planMode">应用到当前项目</label><select id="planMode"><option value="replace" ${plan.mode === "replace" ? "selected" : ""}>替换当前时间线（历史素材保留）</option><option value="append" ${plan.mode === "append" ? "selected" : ""}>追加到当前时间线</option></select></div><div class="field"><label for="planVoice">对白参考音色</label><select id="planVoice"><option value="">不选择</option>${voices}</select><p class="field-hint">${data.speech.ready ? "如有对白请选择已上传的音色。" : "IndexTTS 2.5 尚未部署；可以先应用方案，配置完成后再生成。"}</p></div><p>「确认并开始制作」会生成本方案的 ${plan.shots.length} 个视频片段及其中的对白，使用当前后端与串行任务队列。生成完成后再检查并确认导出。</p><div class="plan-decision-buttons"><button class="button" data-request-rewrite>让 AI 修改方案</button><button class="button" data-plan-apply>仅应用方案</button><button class="button primary" data-plan-start>确认并开始制作</button></div></section><p id="planError" class="workflow-error" role="status"></p>`;
    } else {
      el("planContent").innerHTML =
        `<p>${escape(card.payload.detail || card.payload.message || "")}</p>${card.payload.items ? `<ul>${card.payload.items.map((title) => `<li>${escape(title)}</li>`).join("")}</ul>` : ""}<p class="field-hint">${card.kind === "production_export" ? "请先在工作台顺序预览，并调整对白起点、出点与音量。确认后按最新时间线导出 MP4。" : "确认后执行以上具体操作，取消则不执行。项目变更后需要重新准备操作。"}</p><div class="plan-decision-buttons"><button class="button" data-close-review>返回检查</button><button class="button primary" data-action-approve>确认执行</button></div><p id="planError" class="workflow-error" role="status"></p>`;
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
      story: Object.fromEntries(
        Object.keys(storyLabels).map((key) => [
          key,
          read(root, "story." + key),
        ]),
      ),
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
        throw Error("项目已切换，请重新打开确认事项");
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
        `请修改「${selectedCard.payload.title}」制作方案：`;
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
  el("openIdea").onclick = () => {
    el("ideaError").textContent = "";
    el("ideaDialog").showModal();
    el("filmIdea").focus();
  };
  el("cancelIdea").onclick = () => el("ideaDialog").close();
  el("ideaForm").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await window.StudioAgentBridge.prepare();
      if (el("chatInput").disabled) throw Error("请等待 AI 完成本轮处理");
      const config = await request("/api/model-providers");
      const choice = config.settings.roles.planner || config.settings.default;
      if (!choice) throw Error("请先在模型配置中设置默认模型或策划 Agent 模型");
      const message = `请根据这个想法为我制作视频：${el("filmIdea").value.trim()}\n期望：${el("filmDuration").value}秒，${el("filmStyle").value}，${el("filmDialogue").checked ? "加入简短对白或旁白" : "不需要对白或旁白"}。请主动完成编剧与导演设计，加入适合题材的伏笔、合理转折和呼应，设计镜头语言；先调用 propose_production 提交方案让我确认，不要直接改动时间线或生成。`;
      window.dispatchEvent(
        new CustomEvent("production-idea", { detail: { message } }),
      );
      el("ideaDialog").close();
    } catch (error) {
      el("ideaError").textContent = error.message;
    }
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
  setInterval(poll, 1800);
})();
