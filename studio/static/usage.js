"use strict";

/** Usage is read from the durable ledger, never inferred from chat messages. */
(() => {
  const el = id => document.getElementById(id);
  const t = (key, values) => window.StudioI18n.t(key, values);
  const html = (key, values) => window.StudioI18n.html(key, values);
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  const statuses = { running:"处理中", complete:"成功", failed:"失败", cancelled:"已取消", interrupted:"已中断" };
  const sources = { api:"API 调用", local:"本机推理", command:"命令适配器", demo:"演示" };
  const kinds = { text:"文本", audio:"音频", video:"视频", image:"图片", request:"接口请求" };
  let offset = 0, data = null, serial = 0;
  const amount = value => value == null ? t("未提供") : new Intl.NumberFormat(window.StudioI18n.locale, { maximumFractionDigits: 2 }).format(value);
  function paint() {
    if (!data) return;
    const s = data.summary;
    const stats = [
      ["请求数", `${s.requests} · ${t("失败")} ${s.failed || 0}`],
      ["输入 token", amount(s.input_tokens)], ["输出 token", amount(s.output_tokens)],
      ["缓存命中 token", amount(s.cached_tokens)],
      ["缓存命中率", s.cache_hit_rate == null ? t("未提供") : (s.cache_hit_rate*100).toFixed(1)+"%"],
      ["音频生成时长（秒）", amount(s.output_audio_seconds)],
      ["视频生成时长（秒）", amount(s.output_video_seconds)],
    ];
    el("usageSummary").innerHTML = stats.map(([label, value]) => `<div><span>${html(label)}</span><strong>${escape(value)}</strong></div>`).join("");
    el("usageGroups").innerHTML = data.groups.length ? data.groups.map(g => `<tr><td>${escape(t(sources[g.source]))}</td><td>${escape(g.provider_name)}</td><td>${escape(g.model || "—")}</td><td>${escape(t(kinds[g.kind]))}</td><td>${g.requests}</td><td>${escape(amount(g.input_tokens))}</td><td>${escape(amount(g.output_tokens))}</td><td>${escape(amount(g.cached_tokens))}</td><td>${escape(amount(g.output_audio_seconds))}</td><td>${escape(amount(g.output_video_seconds))}</td></tr>`).join("") : `<tr><td colspan="10">${html("暂无调用记录")}</td></tr>`;
    el("usageRecords").innerHTML = data.records.length ? data.records.map(r => `<tr><td><time>${escape(new Date(r.started*1000).toLocaleString(window.StudioI18n.locale))}</time><small>${escape(r.id)}</small></td><td>${escape(t(sources[r.source]))}<small>${escape(r.provider_name)}</small></td><td>${escape(r.model || "—")}<small>${escape(r.operation || "")}</small></td><td>${escape(t(kinds[r.kind]))}</td><td><span class="usage-state ${escape(r.status)}">${escape(t(statuses[r.status] || r.status))}</span><small>${escape(r.http_status || r.error_code || "")}</small></td><td>${escape(amount(r.input_tokens))}</td><td>${escape(amount(r.output_tokens))}</td><td>${escape(amount(r.cached_tokens))}</td><td>${escape(amount(r.output_audio_seconds))}</td><td>${escape(amount(r.output_video_seconds))}</td><td>${escape(amount(r.latency_ms))}</td><td><details><summary>${html("详情")}</summary><pre>${escape(JSON.stringify(r, null, 2))}</pre></details></td></tr>`).join("") : `<tr><td colspan="12">${html("暂无调用记录")}</td></tr>`;
    el("usagePage").textContent = t("第 {0}–{1} 条，共 {2} 条", [s.requests ? offset+1 : 0, offset+data.records.length, s.requests]);
    el("usagePrevious").disabled = offset === 0;
    el("usageNext").disabled = offset+data.records.length >= s.requests;
  }
  async function load() {
    const current = ++serial;
    el("usageError").textContent = "";
    try {
      const query = new URLSearchParams({limit:"50", offset:String(offset)});
      for (const [name,id] of [["source","usageSource"],["kind","usageKind"],["status","usageStatus"]]) if (el(id).value) query.set(name,el(id).value);
      for (const [name,id] of [["from","usageFrom"],["to","usageTo"]]) if (el(id).value) query.set(name,String(new Date(el(id).value).getTime()/1000));
      if (el("usageProject").checked) {
        const project = window.StudioAgentBridge.referenceContext().projectId;
        if (project) query.set("project_id",project);
      }
      const response = await fetch("/api/usage?"+query);
      const result = await response.json();
      if (!response.ok) throw Error(result.error || t("请求失败"));
      if (current !== serial) return;
      data = result; paint();
    } catch (error) { if (current === serial) el("usageError").textContent = error.message; }
  }
  el("openUsage").onclick = () => { offset=0; el("usageDialog").showModal(); load(); };
  el("usageRefresh").onclick = load;
  el("usageFilters").onchange = () => { offset=0; load(); };
  el("usagePrevious").onclick = () => { offset=Math.max(0,offset-50); load(); };
  el("usageNext").onclick = () => { offset+=50; load(); };
  window.addEventListener("language-change", paint);
  window.addEventListener("workspace-state", () => { if(el("usageDialog").open && el("usageProject").checked) {offset=0;load();} });
})();
