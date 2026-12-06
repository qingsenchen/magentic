"use strict";

/** Auxiliary workspace; opening or filtering never starts a model request. */
(() => {
  const el = id => document.getElementById(id);
  const layout = window.StudioWorkspaceLayout;
  const t = (...args) => window.StudioI18n.t(...args);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const categories = ["agents", "plugins", "skills"];
  const portraits = new Set(["planner", "writer", "storyboard", "art", "editor", "sound"]);
  const categoryNames = {agents:"智能体", plugins:"插件", skills:"Skills"};
  const pluginNames = {
    "sqlite-sessions":"对话记录", "compatible-models":"对话模型", "video-workspace":"分镜与剪辑",
    "asset-library":"角色与素材", "shot-candidates":"候选素材", "dialogue-workspace":"对白与旁白",
    "finishing-tools":"字幕与配乐", "production-workflow":"制作确认", "video-prompts":"创作指导",
    "creative-team":"智能体协作", "bounded-agent-loop":"对话执行", "style-guide":"风格指南",
  };
  const creativePlugins = new Set(["video-workspace", "asset-library", "shot-candidates", "dialogue-workspace", "finishing-tools", "production-workflow", "style-guide"]);
  let data = null, category = "plugins", visible = false, detailOpen = false;
  let loading = false, catalogError = "", catalogController, detailController, detailVersion = 0;
  const selected = {agents:null, plugins:null, skills:null};
  const skillContents = new Map();

  async function request(path, signal) {
    const response = await fetch(path, {signal});
    const value = await response.json();
    if (!response.ok) throw Error(t(value.error || "请求失败"));
    return value;
  }
  const items = () => category === "skills" ? data?.skills.items || [] : data?.[category] || [];
  const name = item => category === "plugins" ? t(pluginNames[item.id] || item.id) : category === "skills" ? item.name : t(item.name);
  function icon(item) {
    if (category === "agents" && item.kind === "agent" && portraits.has(item.id))
      return window.StudioAgentAvatars.markup(item.id);
    const symbol = category === "plugins" ? "i-extensions" : category === "skills" ? "i-script" : "i-chat";
    return `<svg aria-hidden="true"><use href="#${symbol}"/></svg>`;
  }
  function kind(item) {
    if (category === "plugins") return t("已加载");
    if (category === "skills") return t(item.error ? "无法读取" : "技能文件");
    return t(item.kind === "style" ? "风格顾问" : "专业智能体");
  }
  function fact(key, value) {
    return `<dt>${esc(t(key))}</dt><dd>${esc(value)}</dd>`;
  }
  function message(target, text) {
    target.replaceChildren();
    const paragraph = document.createElement("p");
    paragraph.className = "extensions-empty";
    paragraph.textContent = text;
    target.append(paragraph);
  }
  function renderDirectory(target) {
    const path = document.createElement("code");
    path.className = "extensions-directory";
    path.textContent = data?.skills.directory || "";
    target.append(path);
  }
  async function renderDetail(item) {
    const target = el("extensionDetail"), version = ++detailVersion;
    detailController?.abort();
    if (!detailOpen || !item) {
      detailOpen = false;
      target.hidden = true;
      el("extensionsList").hidden = false;
      return;
    }
    target.hidden = false;
    el("extensionsList").hidden = true;
    const description = category === "skills" ? item.description : t(item.description);
    let facts = fact("标识", item.id) + fact("类型", category === "skills" ? "Skills" : category === "plugins" ? t("插件") : kind(item));
    if (category === "agents" && item.kind === "agent") facts += fact("当前模型", item.model || t("未配置"));
    if (category === "plugins") {
      facts += fact("状态", t("已加载"));
      if (item.services.length) facts += fact("提供的服务", item.services.join(", "));
      if (item.requires.length) facts += fact("依赖服务", item.requires.join(", "));
    }
    if (category === "skills") facts += fact("技能目录", data.skills.directory) + fact("文件", `${item.id}/SKILL.md`) + fact("状态", t("仅查看，未接入 AI 执行"));
    target.innerHTML = `<button type="button" class="extension-detail-back" data-extension-back>${esc(t("返回列表"))}</button><div class="extension-detail-heading">${icon(item)}<div><h2>${esc(name(item))}</h2><p>${esc(kind(item))}</p></div></div>` +
      (description ? `<p class="extension-description">${esc(description)}</p>` : "") + `<dl class="extension-facts">${facts}</dl>`;
    if (category === "plugins") {
      const heading = document.createElement("h3");
      heading.textContent = t("工具") + ` (${item.tools.length})`;
      target.append(heading);
      for (const tool of item.tools) {
        const row = document.createElement("div");
        row.className = "extension-tool";
        row.innerHTML = `<code>${esc(tool.name)}</code><p>${esc(t(tool.description))}</p>`;
        target.append(row);
      }
      if (!item.tools.length) {
        const text = document.createElement("p");
        text.className = "extensions-empty";
        text.textContent = t("此插件不提供独立工具");
        target.append(text);
      }
    }
    if (category !== "skills") return;
    const heading = document.createElement("h3");
    heading.textContent = "SKILL.md";
    const content = document.createElement("pre");
    content.className = "extension-skill-content";
    target.append(heading, content);
    if (item.error) { content.textContent = t(item.error); return; }
    content.textContent = t("读取中…");
    detailController = new AbortController();
    try {
      const detail = skillContents.get(item.id) || await request(`/api/extensions/skills/${encodeURIComponent(item.id)}`, detailController.signal);
      if (version !== detailVersion) return;
      skillContents.set(item.id, detail);
      // Treat skill instructions as file content, never HTML or executable code.
      content.textContent = detail.content;
    } catch (error) {
      if (error.name !== "AbortError" && version === detailVersion) content.textContent = error.message;
    }
  }
  function renderList() {
    const query = el("extensionsSearch").value.trim().toLocaleLowerCase();
    const matching = items().filter(item => [item.id, name(item), item.description, t(item.description), ...(item.tools || []).map(tool => tool.name)]
      .join(" ").toLocaleLowerCase().includes(query));
    const list = el("extensionsList");
    list.replaceChildren();
    const groups = new Map();
    for (const item of matching) {
      const group = category === "agents" ? (item.kind === "style" ? "风格顾问" : "专业智能体") : category === "skills" ? "已收录" : creativePlugins.has(item.id) ? "创作工具" : Object.hasOwn(pluginNames, item.id) ? "对话与模型" : "其他插件";
      if (!groups.has(group)) {
        const section = document.createElement("section");
        section.className = "extension-group";
        const heading = document.createElement("h3");
        heading.textContent = t(group);
        const grid = document.createElement("div");
        grid.className = "extension-grid";
        section.append(heading, grid);
        list.append(section);
        groups.set(group, grid);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "extension-item";
      button.dataset.extensionId = item.id;
      const subtitle = category === "skills" ? item.description : t(item.description);
      button.innerHTML = `<span class="extension-item-icon">${icon(item)}</span><span class="extension-item-text"><strong>${esc(name(item))}</strong><small>${esc(subtitle || kind(item))}</small></span><svg class="extension-item-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>`;
      button.onclick = () => {
        selected[category] = item.id;
        detailOpen = true;
        renderDetail(item);
        el("extensionDetail").querySelector("[data-extension-back]").focus({preventScroll:true});
        document.querySelector(".extensions-scroll").scrollTop = 0;
      };
      groups.get(group).append(button);
    }
    if (!matching.length) {
      const emptySkills = !query && category === "skills";
      message(list, t(query ? "没有匹配的扩展" : emptySkills ? "尚无 Skills。将 <名称>/SKILL.md 放入以下目录后刷新。" : "暂无条目"));
      if (emptySkills) renderDirectory(list);
    }
    renderDetail(matching.find(item => item.id === selected[category]));
  }
  function render() {
    el("extensionsError").hidden = !catalogError;
    el("extensionsError").textContent = catalogError ? t("无法读取扩展：{0}", [t(catalogError)]) : "";
    for (const button of el("extensionsTabs").querySelectorAll("[data-extension-category]")) {
      const active = button.dataset.extensionCategory === category;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
    el("extensionsContent").setAttribute("aria-labelledby", "extensionsTab-" + category);
    el("extensionsCategoryHeading").textContent = category === "skills" ? "Skills" : t(categoryNames[category]);
    el("extensionsCategoryHeading").removeAttribute("data-i18n");
    if (!data) {
      message(el("extensionsList"), t(loading ? "读取中…" : "暂无条目"));
      renderDetail(null);
      return;
    }
    for (const key of categories) document.querySelector(`[data-extension-count="${key}"]`).textContent = key === "skills" ? data.skills.items.length : data[key].length;
    const status = el("extensionsStatus");
    status.hidden = category !== "skills" || !(data.skills.error || data.skills.truncated);
    status.textContent = data.skills.error ? t(data.skills.error) : data.skills.truncated ? t("仅显示前 200 个 Skills") : "";
    renderList();
  }
  async function load() {
    catalogController?.abort();
    const controller = catalogController = new AbortController();
    loading = true;
    catalogError = "";
    el("extensionsRefresh").disabled = true;
    el("extensionsError").hidden = true;
    el("extensionsWorkspace").setAttribute("aria-busy", "true");
    render();
    try {
      const value = await request("/api/extensions", controller.signal);
      if (controller !== catalogController) return;
      data = value;
      skillContents.clear();
      render();
    } catch (error) {
      if (error.name !== "AbortError" && controller === catalogController) {
        catalogError = error.message;
        render();
      }
    } finally {
      if (controller === catalogController) {
        loading = false;
        el("extensionsRefresh").disabled = false;
        el("extensionsWorkspace").setAttribute("aria-busy", "false");
        if (!data) render();
      }
    }
  }
  function setCategory(value) {
    if (!categories.includes(value)) return;
    category = value;
    detailOpen = false;
    el("extensionsSearch").value = "";
    render();
  }
  el("extensionsTabs").addEventListener("click", event => {
    const button = event.target.closest("[data-extension-category]");
    if (button) setCategory(button.dataset.extensionCategory);
  });
  el("extensionsTabs").addEventListener("keydown", event => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = categories.indexOf(category);
    const next = event.key === "Home" ? 0 : event.key === "End" ? 2 : (index + (["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1) + 3) % 3;
    setCategory(categories[next]);
    el("extensionsTab-" + category).focus();
  });
  el("extensionsSearch").addEventListener("input", () => { detailOpen = false; render(); });
  el("extensionDetail").addEventListener("click", event => {
    if (!event.target.closest("[data-extension-back]")) return;
    detailOpen = false;
    render();
    [...el("extensionsList").querySelectorAll("[data-extension-id]")].find(button => button.dataset.extensionId === selected[category])?.focus({preventScroll:true});
  });
  el("extensionsRefresh").addEventListener("click", load);
  window.addEventListener("workspace-layout", () => {
    const open = layout.getPage() === "extensions";
    if (open && !visible) load();
    if (!open && visible) { catalogController?.abort(); detailController?.abort(); ++detailVersion; }
    visible = open;
  });
  window.addEventListener("language-change", render);
  window.addEventListener("model-providers-changed", () => { if (visible) load(); });
  visible = layout.getPage() === "extensions";
  if (visible) load();
})();
