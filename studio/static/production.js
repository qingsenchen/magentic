"use strict";

/** Durable approvals live beside the tool request in the conversation. */
(() => {
  const el = id => document.getElementById(id);
  const t = (...args) => window.StudioI18n.t(...args);
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  const html = (key, args) => escape(t(key, args));
  const views = new Map();
  const fallback = document.createElement("div");
  fallback.id = "approvalCards";
  fallback.className = "approval-cards";
  let projectId = null, data = null, polling = false, deciding = false, running = false;
  let signature = "";
  let decisionVersion = 0;

  async function request(path, body) {
    const response = await fetch(path, body === undefined ? {} : {
      method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) {
      const error = Error(t(value.error || "请求失败"));
      error.status = response.status;
      throw error;
    }
    return value;
  }

  function backendSummary(count, selected) {
    const backend = selected || window.StudioAgentBridge.referenceContext().videoBackend;
    return backend ? `<div class="approval-model"><span>${escape(backend.name)}</span><span>${html("{0} × {1} 秒", [count, backend.duration])}</span>${backend.paid ? `<span class="approval-cost">${html("平台计费")}</span>` : ""}</div>` : "";
  }

  function statusLabel(card) {
    if (card.status === "pending") return t(card.kind==='question' ? "待选择" : "待确认");
    if (card.status === "rejected") return t("已取消");
    if (card.status === "superseded") return t("已替换");
    if (card.result?.status==='answered') return t("已回答");
    return t(card.result?.status === "applied" ? "已应用" : card.result?.job_ids || card.result?.export_job ? "已提交" : "已执行");
  }

  function content(card) {
    const payload = card.payload;
    if(card.kind==='question') {
      if(card.status!=='pending')return card.result?.answer?`<p class="approval-answer">${escape(card.result.answer)}</p>`:'';
      return `<div class="question-options" role="radiogroup" aria-label="${escape(payload.question)}">${payload.options.map((option,index)=>`<label class="question-option"><input type="radio" name="question-${escape(card.id)}" value="${index}"><span class="question-index">${index+1}</span><span><strong>${escape(option.label)}</strong>${option.description?`<small>${escape(option.description)}</small>`:''}</span></label>`).join('')}</div><label class="question-answer-label">${html("补充或其他回答")}<textarea data-question-answer rows="2" maxlength="2000"></textarea></label>`;
    }
    if (card.kind === "plan") {
      return `<p class="approval-subject">${escape(payload.title)}</p><p>${escape(payload.summary)}</p>
        <ul class="approval-items">${payload.shots.map(shot => `<li>${escape(shot.title)}</li>`).join("")}</ul>
        <p class="approval-impact">${html(payload.mode === "append" ? "追加到当前时间线" : "替换当前时间线（历史素材保留）")}</p>
        ${card.status === "pending" ? backendSummary(payload.shots.length) : ""}`;
    }
    const generating = payload.tool?.startsWith("generate_");
    return `<p>${escape(t(generating ? "生成 {0} 项" : payload.detail || payload.message || "", generating ? [payload.items?.length || 0] : undefined))}</p>
      ${payload.items?.length ? `<ul class="approval-items">${payload.items.map(item => `<li>${escape(item)}</li>`).join("")}</ul>` : ""}
      ${card.status === "pending" && payload.tool === "generate_scenes" ? backendSummary(payload.items.length, payload.model) : ""}`;
  }

  function field(name, label, value, multiline = true) {
    return `<div class="field"><label>${html(label)}${multiline ? `<textarea data-plan-field="${name}" rows="3">${escape(value)}</textarea>` : `<input data-plan-field="${name}" maxlength="100" value="${escape(value)}">`}</label></div>`;
  }

  function planEditor(view, plan = view.card.payload) {
    const root = view.node.querySelector(".plan-editor");
    root.innerHTML = `<div class="plan-overview">${field("title", "名称", plan.title, false)}${field("summary", "说明", plan.summary)}</div>
      <div class="plan-script-editor"></div>
      <details class="plan-section"><summary>${html("镜头")}<span>${plan.shots.length}</span></summary><div class="plan-shots">${plan.shots.map((shot, index) => `<details class="plan-shot" data-shot="${index}"><summary>${escape(shot.title)}</summary><div class="plan-shot-fields">
        ${field("title", "名称", shot.title, false)}${field("prompt", "描述", shot.prompt)}
        <details class="plan-shot-options"><summary>${html("更多属性")}</summary>${field("camera", "镜头语言", shot.camera || "")}${field("purpose", "镜头用途", shot.purpose || "")}${field("dialogue", "对白", shot.dialogue || "")}</details>
      </div></details>`).join("")}</div></details>
      <label class="field plan-mode">${html("应用方式")}<select data-plan-mode><option value="replace" ${plan.mode === "replace" ? "selected" : ""}>${html("替换当前时间线（历史素材保留）")}</option><option value="append" ${plan.mode === "append" ? "selected" : ""}>${html("追加到当前时间线")}</option></select></label>`;
    const script = window.StudioMarkdownEditor.mount(root.querySelector(".plan-script-editor"), {value:plan.story?.markdown || ""});
    script.input.dataset.planField = "story.markdown";
    view.editorReady = true;
    if (view.card.status !== "pending") root.querySelectorAll("input,textarea,select,button").forEach(node => node.disabled = true);
  }

  function readPlan(view) {
    if (!view.editorReady) return structuredClone(view.card.payload);
    const root = view.node.querySelector(".plan-editor");
    const read = (node, key) => node.querySelector(`[data-plan-field="${key}"]`).value.trim();
    return {
      title:read(root,"title"), summary:read(root,"summary"), mode:root.querySelector("[data-plan-mode]").value,
      story:{markdown:root.querySelector('[data-plan-field="story.markdown"]').value},
      shots:[...root.querySelectorAll("[data-shot]")].map(node => Object.fromEntries(["title","prompt","camera","purpose","dialogue"].map(key => [key,read(node,key)]))),
    };
  }

  function renderView(view) {
    const card = view.card, pending = card.status === "pending";
    view.conflict = false;
    view.node.className = `approval-card approval-${card.status}`;
    view.node.setAttribute("aria-label", t(card.title));
    view.node.innerHTML = `<header class="approval-heading"><svg aria-hidden="true"><use href="#${pending ? "i-help" : card.status === "approved" ? "i-check" : "i-unlink"}"></use></svg><strong>${html(card.title)}</strong><span class="approval-state" role="status">${escape(statusLabel(card))}</span></header>
      <div class="approval-body">${content(card)}</div>
      ${card.kind === "plan" ? `<details class="approval-details"><summary>${html(pending ? "查看并修改方案" : "查看方案")}</summary><div class="plan-editor"></div></details>` : ""}
      ${pending ? `${card.kind === "plan" ? `<label class="field plan-voice" ${card.payload.shots.some(shot => shot.dialogue) ? "" : "hidden"}>${html("对白参考音色")}<select data-plan-voice><option value="">${html("不选择")}</option>${data.voices.map(voice => `<option value="${escape(voice.id)}">${escape(voice.name)}</option>`).join("")}</select></label>` : ""}
      <div class="approval-actions"><button type="button" class="button small" data-decision="reject">${html("取消")}</button>${card.kind==='question'?'':`<button type="button" class="text-link" data-rewrite>${html("提出修改")}</button>`}<span class="approval-action-spacer"></span>
      ${card.kind === "plan" ? `<button type="button" class="button small" data-plan-apply>${html("仅应用")}</button><button type="button" class="button primary small" data-plan-start>${html("应用并生成")}</button>` : `<button type="button" class="button primary small ${card.payload.tool?.startsWith("delete_") ? "approval-destructive" : ""}" data-decision="approve">${html(card.kind === "production_export" || card.payload.tool === "export_video" ? "确认导出" : card.payload.tool?.startsWith("delete_") ? "确认删除" : card.payload.tool?.startsWith("generate_") ? "确认生成" : "确认执行")}</button>`}</div>
      <p class="workflow-error" role="alert" hidden></p>` : ""}`;
    view.editorReady = false;
    if(card.kind==='question'&&pending)view.node.querySelector('[data-decision="approve"]').textContent=t('提交选择');
    const details = view.node.querySelector(".approval-details");
    if (details) details.ontoggle = () => {
      if (details.open && !view.editorReady) {
        planEditor(view);
        if (!pending) view.node.querySelectorAll(".plan-editor input,.plan-editor textarea,.plan-editor select,.plan-editor button").forEach(node => node.disabled = true);
      }
    };
    view.node.oninput = () => {
      if(card.kind==='question'){updateControls();return;}
      if (card.kind !== "plan" || !pending || !view.editorReady) return;
      const plan = readPlan(view);
      view.node.querySelector(".plan-voice").hidden = !plan.shots.some(shot => shot.dialogue);
      view.node.querySelectorAll("[data-shot]").forEach((node,index) => node.querySelector("summary").textContent = plan.shots[index].title);
      view.node.querySelector(".approval-subject").textContent = plan.title;
      view.node.querySelector(".approval-impact").textContent = t(plan.mode === "append" ? "追加到当前时间线" : "替换当前时间线（历史素材保留）");
    };
    view.node.onchange=()=>{if(card.kind==='question')updateControls();};
    view.node.onkeydown = event => {
      if (card.kind !== 'question' || event.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      view.node.querySelector('[data-decision="approve"]')?.click();
    };
    view.node.onclick = async event => {
      const action = event.target.closest("[data-decision],[data-plan-apply],[data-plan-start],[data-rewrite]");
      if (!action || action.disabled) return;
      const rewrite = action.hasAttribute("data-rewrite");
      let extra = card.kind === "plan" && !rewrite && action.dataset.decision !== "reject" ? {
        plan:readPlan(view), execute:action.hasAttribute("data-plan-start"), voice_id:view.node.querySelector("[data-plan-voice]").value || null,
      } : {};
      if(card.kind==='question'&&action.dataset.decision==='approve')extra=questionAnswer(view);
      const success = await decide(view, rewrite ? "reject" : action.dataset.decision || "approve", extra);
      if(success && card.kind==='question' && action.dataset.decision==='approve' && projectId===card.project_id) {
        const answer=view.card.result?.answer;
        window.dispatchEvent(new CustomEvent('chat-submit-choice',{detail:{projectId,text:t('关于「{0}」，我的选择是：{1}',[card.payload.question,answer])}}));
      }
      if (success && rewrite && projectId === card.project_id) {
        window.dispatchEvent(new CustomEvent("chat-draft", {detail:{projectId, text:t("请修改「{0}」：", [card.payload.title || t(card.title)])}}));
      }
    };
  }

  function questionAnswer(view) {
    const option=view.node.querySelector('input[type=radio]:checked');
    return {option_index:option?Number(option.value):null,answer:view.node.querySelector('[data-question-answer]')?.value.trim()||''};
  }

  function updateControls() {
    for (const view of views.values()) {
      if (view.card.status !== "pending") continue;
      view.node.querySelectorAll(".approval-actions button").forEach(button => {
        const executes = button.matches('[data-decision="approve"],[data-plan-apply],[data-plan-start]');
        button.disabled = deciding || running || (view.conflict && executes);
        if(view.card.kind==='question'&&executes){const answer=questionAnswer(view);button.disabled ||= answer.option_index===null&&!answer.answer;}
      });
      if (view.card.kind === 'question') {
        view.node.querySelectorAll('input,textarea').forEach(input => input.disabled = deciding || running);
      }
      const badge = view.node.querySelector(".approval-state");
      badge.textContent = view.submitting ? t("正在提交…") : statusLabel(view.card);
      view.node.setAttribute("aria-busy", String(!!view.submitting));
    }
  }

  function reconcile(active = running) {
    running = active;
    const messages = el("chatMessages");
    if (!data || !messages) return;
    const nearBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
    const focus = document.activeElement;
    // Reuse nodes so chat polling cannot discard an expanded review or typed edit.
    const slots = new Map();
    messages.querySelectorAll("[data-approval-slot]").forEach(slot => {
      if (!slots.has(slot.dataset.approvalSlot)) slots.set(slot.dataset.approvalSlot,slot);
    });
    for (const card of [...data.approvals].reverse()) {
      let view = views.get(card.id);
      if (!view) {
        view = {node:document.createElement("article"),card};
        view.node.dataset.approvalId = card.id;
        views.set(card.id,view);
      }
      view.card = card;
      const key = JSON.stringify([card.status,card.payload,card.result]);
      if (view.signature !== key) { view.signature = key; renderView(view); }
      const parent = slots.get(card.id) || (card.status === "pending" || !card.run_id ? fallback : null);
      if (parent && view.node.parentNode !== parent) parent.append(view.node);
      else if (!parent) view.node.remove();
    }
    for (const [id,view] of views) {
      if (!data.approvals.some(card => card.id === id)) {view.node.remove();views.delete(id);}
    }
    if (fallback.parentNode !== messages) messages.append(fallback);
    if (focus?.isConnected && document.activeElement !== focus) focus.focus({preventScroll:true});
    updateControls();
    if (nearBottom) messages.scrollTop = messages.scrollHeight;
  }

  function paint() {
    if (!data) return;
    reconcile();
  }

  async function poll() {
    if (!projectId || polling || deciding) return;
    polling = true;
    const target = projectId;
    const version = decisionVersion;
    try {
      const next = await request(`/api/projects/${target}/production`);
      if (target !== projectId || version !== decisionVersion) return;
      const key = JSON.stringify(next);
      data = next;
      if (key !== signature) {signature = key;paint();}
    } catch (error) {
      if (target === projectId) window.dispatchEvent(new CustomEvent("chat-error",{detail:error.message}));
    } finally {polling = false;}
  }

  async function decide(view, decision, extra = {}) {
    if (deciding || running || view.card.status !== "pending") return false;
    const card = view.card;
    decisionVersion++;
    deciding = true; view.submitting = true;
    const errorNode = view.node.querySelector(".workflow-error");
    errorNode.hidden = true;
    updateControls();
    let success = false;
    try {
      const context = await window.StudioAgentBridge.prepare();
      if (context.project_id !== card.project_id) throw Error(t("项目已切换，请重新打开确认事项"));
      const result = await request(`/api/projects/${card.project_id}/approvals/${card.id}`, {decision,revision:context.revision,...extra});
      // Record success immediately, even if the following workspace refresh fails.
      success = true;
      if (projectId === card.project_id) {
        data.approvals = data.approvals.map(item => item.id === card.id
          ? {...item,status:decision === "approve" ? "approved" : "rejected",result}
          : item);
        reconcile();
        await window.StudioAgentBridge.sync(card.project_id);
      }
    } catch (error) {
      if (projectId === card.project_id) {
        if (error.status === 409) view.conflict = true;
        const target = view.node.querySelector(".workflow-error");
        if (target) {target.hidden = false;target.textContent = error.message;}
        else window.dispatchEvent(new CustomEvent("chat-error",{detail:error.message}));
      }
    } finally {
      deciding = false; view.submitting = false;
      updateControls();
      await poll();
    }
    return success;
  }

  window.StudioProduction = {reconcile};
  window.addEventListener("workspace-state", event => {
    if (projectId !== event.detail.projectId) {
      projectId = event.detail.projectId;
      data = null; signature = ""; running = false;
      views.clear(); fallback.replaceChildren(); fallback.remove();
      poll();
    }
  });
  window.addEventListener("language-change", () => {
    for (const view of views.values()) {
      const plan = view.editorReady ? readPlan(view) : null;
      const question=view.card.kind==='question'&&view.card.status==='pending'?questionAnswer(view):null;
      const expanded = [...view.node.querySelectorAll("details")].map(node => node.open);
      const voice = view.node.querySelector("[data-plan-voice]")?.value;
      renderView(view);
      if (plan) planEditor(view,plan);
      view.node.querySelectorAll("details").forEach((node,index) => node.open = expanded[index]);
      if (voice) view.node.querySelector("[data-plan-voice]").value = voice;
      if(question){if(question.option_index!==null)view.node.querySelector(`input[value="${question.option_index}"]`).checked=true;view.node.querySelector('[data-question-answer]').value=question.answer;}
    }
    paint();
  });
  setInterval(poll,1800);
})();
