"use strict";

/** Independent editing surfaces; no wizard and no hidden model requests. */
(() => {
  const el = id => document.getElementById(id), bridge = window.StudioAgentBridge;
  const t = (key, values) => window.StudioI18n.t(key, values), h = (key, values) => window.StudioI18n.html(key, values);
  const esc = escapeHTML;
  let mode, projectId, draft, original, files = [], saving = false;
  const titles = { subtitles:"字幕", sounds:"配乐与音效", output:"导出设置" };
  const base = () => `/api/projects/${projectId}/finishing`;
  function check() { if (bridge.isLocked()) throw Error(t("AI 正在处理，请稍后操作")); }
  async function run(fn) {
    if (saving) return;
    saving = true;
    try { check(); await fn(); } catch (error) { el("finishingError").textContent = error.message; toast(error.message, true); }
    finally { saving = false; }
  }
  async function open(next) {
    check(); const context = await bridge.prepare(); projectId = context.project_id;
    const value = await api(base()); mode = next; draft = structuredClone(value.finishing); original = JSON.stringify(value.finishing); files = value.sound_assets;
    paint(); el("finishingDialog").showModal();
  }
  const number = (name, value, extra = "") => `<input type="number" step="0.01" data-value="${name}" value="${value}" ${extra}>`;
  function paint() {
    el("finishingTitle").textContent = t(titles[mode]); el("finishingError").textContent = "";
    if (mode === "subtitles") {
      el("finishingContent").innerHTML = `<div class="finishing-actions"><button class="button" data-add-cue>${h("添加字幕")}</button><label class="button">${h("导入 SRT / VTT")}<input type="file" id="subtitleInput" accept=".srt,.vtt" hidden></label><button class="button" data-download="srt">SRT ↓</button><button class="button" data-download="vtt">VTT ↓</button></div><div class="finishing-list">${draft.subtitles.map(c => `<article data-cue="${c.id}" class="subtitle-row"><label>${h("入点（秒）")}${number("start",c.start,'min="0"')}</label><label>${h("出点（秒）")}${number("end",c.end,'min="0"')}</label><textarea data-value="text" rows="2" maxlength="2000" aria-label="${h("字幕内容")}">${esc(c.text)}</textarea><button class="icon-button" data-remove-cue="${c.id}" aria-label="${h("删除")}">×</button></article>`).join("") || `<p class="field-hint">${h("暂无字幕")}</p>`}</div>`;
    } else if (mode === "sounds") {
      el("finishingContent").innerHTML = `<div class="finishing-actions"><label class="button">${h("上传配乐或音效")}<input id="soundInput" type="file" accept="audio/*" hidden></label><select id="soundAsset" aria-label="${h("音频素材")}">${files.map(f=>`<option value="${f.id}">${esc(f.name)} · ${f.duration.toFixed(2)}s</option>`).join("")}</select><button class="button" data-add-sound ${files.length ? "" : "disabled"}>${h("加入音轨")}</button></div><div class="finishing-list">${draft.sounds.map(c => `<article data-sound="${c.id}" class="soundtrack-row"><div class="soundtrack-heading"><strong>${esc(files.find(f=>f.id===c.asset_id)?.name || c.asset_id)}</strong><button class="icon-button" data-remove-sound="${c.id}" aria-label="${h("删除")}">×</button></div><audio controls preload="none" src="/sounds/${c.asset_id}"></audio><div class="soundtrack-fields">${[["start","起点（秒）"],["trim_start","入点（秒）"],["trim_end","出点（秒）"],["volume","音量"],["fade_in","淡入（秒）"],["fade_out","淡出（秒）"]].map(([key,label])=>`<label>${h(label)}${number(key,c[key],'min="0"')}</label>`).join("")}<label><input data-value="muted" type="checkbox" ${c.muted?"checked":""}>${h("静音")}</label></div></article>`).join("") || `<p class="field-hint">${h("暂无配乐或音效")}</p>`}</div>`;
    } else {
      const o = draft.output;
      el("finishingContent").innerHTML = `<div class="finishing-actions"><button class="button" data-preset="1920,1080">16:9 · 1080p</button><button class="button" data-preset="1080,1920">9:16 · 1080p</button><button class="button" data-preset="1080,1080">1:1 · 1080p</button><button class="button" data-preset="864,480">864 × 480</button></div><div class="output-fields"><label>${h("宽度")}<input data-output="width" type="number" step="2" min="64" max="3840" value="${o.width}"></label><label>${h("高度")}<input data-output="height" type="number" step="2" min="64" max="3840" value="${o.height}"></label><label>${h("帧率")}<select data-output="fps">${[24,25,30,50,60].map(f=>`<option ${o.fps===f?"selected":""}>${f}</option>`).join("")}</select></label><label>${h("画面适配")}<select data-output="fit"><option value="contain" ${o.fit==="contain"?"selected":""}>${h("保留全画面")}</option><option value="cover" ${o.fit==="cover"?"selected":""}>${h("裁剪填满")}</option></select></label><label><input type="checkbox" data-output="burn_subtitles" ${o.burn_subtitles?"checked":""}>${h("烧录字幕")}</label></div>`;
    }
    el("finishingContent").insertAdjacentHTML("beforeend", `<div class="dialog-actions"><button class="button" data-cancel>${h("取消")}</button><button class="button primary" data-save>${h("保存")}</button></div>`);
  }
  function collect() {
    el("finishingContent").querySelectorAll("[data-cue],[data-sound]").forEach(row => {
      const list = row.dataset.cue ? draft.subtitles : draft.sounds, item = list.find(c=>c.id===(row.dataset.cue || row.dataset.sound));
      row.querySelectorAll("[data-value]").forEach(node=>item[node.dataset.value]=node.type==="checkbox"?node.checked:node.tagName==="TEXTAREA"?node.value:Number(node.value));
    });
    el("finishingContent").querySelectorAll("[data-output]").forEach(node=>draft.output[node.dataset.output]=node.type==="checkbox"?node.checked:["width","height","fps"].includes(node.dataset.output)?Number(node.value):node.value);
  }
  async function save() {
    collect(); const context = await bridge.prepare();
    if (context.project_id!==projectId) throw Error(t("项目已切换"));
    const fresh = await api(base());
    if (JSON.stringify(fresh.finishing)!==original) throw Error(t("项目已更新，请刷新后重试"));
    await api(base(),{revision:fresh.revision,finishing:draft},"PUT"); await bridge.sync(projectId);
  }
  el("finishingContent").onclick = event => {
    if (saving) return;
    if (event.target.closest("[data-cancel]")) {el("finishingDialog").close();return;}
    if (event.target.closest("[data-save]")) { run(async()=>{await save();el("finishingDialog").close();});return; }
    const add = event.target.closest("[data-add-cue],[data-add-sound],[data-remove-cue],[data-remove-sound],[data-preset],[data-download]");
    if (!add) return; collect();
    if (add.hasAttribute("data-add-cue")) {const start=draft.subtitles.at(-1)?.end || 0;draft.subtitles.push({id:crypto.randomUUID(),start,end:start+2,text:""});}
    if (add.hasAttribute("data-add-sound")) {const f=files.find(f=>f.id===el("soundAsset").value);if(f)draft.sounds.push({id:crypto.randomUUID(),asset_id:f.id,start:0,trim_start:0,trim_end:f.duration,volume:1,fade_in:0,fade_out:0,muted:false});}
    if (add.dataset.removeCue) draft.subtitles=draft.subtitles.filter(c=>c.id!==add.dataset.removeCue);
    if (add.dataset.removeSound) draft.sounds=draft.sounds.filter(c=>c.id!==add.dataset.removeSound);
    if (add.dataset.preset) [draft.output.width,draft.output.height]=add.dataset.preset.split(",").map(Number);
    if (add.dataset.download) {
      const fmt=add.dataset.download, stamp=s=>{const ms=Math.round(s*1000);return `${String(Math.floor(ms/3600000)).padStart(2,"0")}:${String(Math.floor(ms/60000)%60).padStart(2,"0")}:${String(Math.floor(ms/1000)%60).padStart(2,"0")}${fmt==="vtt"?".":","}${String(ms%1000).padStart(3,"0")}`;};
      const text=(fmt==="vtt"?"WEBVTT\n\n":"")+draft.subtitles.map((c,i)=>`${i+1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}`).join("\n\n")+"\n";
      const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=`subtitles.${fmt}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
    }
    paint();
  };
  el("finishingContent").onchange = event => {
    if(event.target.id==="subtitleInput") run(async()=>{const file=event.target.files[0];if(!file)return;if(file.size>2000000)throw Error(t("字幕文件过大"));collect();draft.subtitles=(await api(base()+"/parse-subtitles",{text:await file.text()})).subtitles;paint();});
    if(event.target.id==="soundInput") run(async()=>{const file=event.target.files[0];if(!file)return;collect();const response=await fetch(base()+"/sound-upload",{method:"POST",headers:{"Content-Type":"application/octet-stream","X-File-Name":encodeURIComponent(file.name)},body:file});const f=await response.json();if(!response.ok)throw Error(f.error);files=(await api(base())).sound_assets;paint();});
  };
  for(const [id,value] of [["openSubtitles","subtitles"],["openSoundtrack","sounds"],["openOutput","output"]])el(id).onclick=()=>run(()=>open(value));
  for (const id of ["editSoundtrack","soundtrackLane"]) el(id).onclick=()=>run(()=>open("sounds"));
  for (const id of ["editSubtitles","subtitleLane"]) el(id).onclick=()=>run(()=>open("subtitles"));
  window.addEventListener("workspace-state",()=>{const o=bridge.referenceContext().project?.finishing?.output;if(o)document.querySelector(".format-tag").textContent=`${o.width} × ${o.height} · ${o.fps} FPS`;});
  el("backupProject").onclick=()=>run(async()=>{const c=await bridge.prepare();const a=document.createElement("a");a.href=`/api/projects/${c.project_id}/bundle`;a.download="project.magentic.zip";a.click();});
  el("restoreProject").onclick=()=>el("bundleInput").click();
  el("bundleInput").onchange=()=>run(async()=>{const file=el("bundleInput").files[0];if(!file)return;await bridge.prepare();const response=await fetch("/api/projects/import-bundle",{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file});const data=await response.json();if(!response.ok)throw Error(data.error);localStorage.setItem("story-project",data.project.id);location.reload();});
  window.addEventListener("language-change",()=>{if(el("finishingDialog").open){collect();paint();}});
  window.addEventListener("workspace-state",()=>{if(el("finishingDialog").open&&bridge.referenceContext().projectId!==projectId)el("finishingDialog").close();});
})();
