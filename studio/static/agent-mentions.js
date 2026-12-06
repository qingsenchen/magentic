"use strict";

/** Stable human portraits for the six production specialists. */
window.StudioAgentAvatars = (() => {
  const labels = {planner:"导演",writer:"编剧",storyboard:"分镜师",art:"美术",editor:"剪辑师",sound:"声音设计师"};
  const role = id => Object.hasOwn(labels, id) ? id : "planner";
  function markup(id) {
    const key = role(id);
    return `<svg class="agent-avatar" role="img" aria-label="${window.StudioI18n.html(labels[key])}" viewBox="0 0 64 64"><use href="#avatar-${key}"></use></svg>`;
  }
  function element(id) {
    const key = role(id), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("agent-avatar");
    svg.setAttribute("viewBox", "0 0 64 64");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", window.StudioI18n.t(labels[key]));
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", `#avatar-${key}`);
    svg.append(use);
    return svg;
  }
  return {markup, element};
})();

/** Explicit @mentions are plain draft text; the server validates routing again. */
window.StudioAgentMentions = (() => {
  function mount(input, { onChange = () => {} } = {}) {
    const t = window.StudioI18n;
    const menu = document.getElementById("agentMentionMenu");
    const hint = document.getElementById("agentMentionHint");
    let entries = [], matches = [], active = 0, range = null, dismissed = false;
    function selected() {
      const tokens = [...input.value.matchAll(/(?:^|\s)@([^\s@，。！？、：；,!?;:]+)/gu)].map(match => match[1]);
      return entries.filter(item => tokens.includes(item.id) || tokens.includes(item.name));
    }
    function selection() {
      const items = selected();
      return { agents: items.filter(item => item.kind === "agent"), styles: items.filter(item => item.kind === "style") };
    }
    function close() {
      menu.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    function refresh() {
      const chosen = selected();
      hint.hidden = !chosen.length;
      hint.textContent = chosen.length
        ? t.t("本轮：{0}", [chosen.map(item => t.t(item.name)).join(" · ")])
        : t.t("输入 @ 指定智能体，默认自动分工");
      const before = input.value.slice(0, input.selectionStart);
      const match = before.match(/(?:^|\s)@([^\s@，。！？、：；,!?;:]*)$/u);
      if (!match || input.disabled || dismissed || document.activeElement !== input) { close(); return; }
      range = { start: input.selectionStart - match[1].length - 1, end: input.selectionStart };
      const query = match[1].toLowerCase();
      matches = entries.filter(item => `${item.id} ${item.name} ${t.t(item.name)} ${t.t(item.description)}`.toLowerCase().includes(query));
      if (!matches.length) { close(); return; }
      active = Math.min(active, matches.length - 1);
      menu.replaceChildren();
      for (const [index, item] of matches.entries()) {
        const button = document.createElement("button");
        button.type = "button"; button.id = `agent-mention-${index}`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(index === active));
        const name = document.createElement("strong"); name.textContent = "@" + t.t(item.name);
        const kind = document.createElement("small"); kind.textContent = t.t(item.kind === "agent" ? "专业智能体" : "风格顾问");
        const description = document.createElement("span"); description.textContent = t.t(item.description);
        if (item.kind === "agent") {
          button.classList.add("has-agent-avatar");
          button.append(window.StudioAgentAvatars.element(item.id));
        }
        button.append(name, kind, description);
        button.onmousedown = event => event.preventDefault();
        button.onclick = () => choose(index);
        menu.append(button);
      }
      menu.hidden = false;
      input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-activedescendant", `agent-mention-${active}`);
      menu.children[active]?.scrollIntoView({ block: "nearest" });
    }
    function choose(index) {
      const item = matches[index];
      if (!item || !range) return;
      // Replacing a professional mention avoids accidentally addressing two agents.
      let prefix = input.value.slice(0, range.start), suffix = input.value.slice(range.end);
      if (item.kind === "agent") {
        const names = new Set(entries.filter(entry => entry.kind === "agent").flatMap(entry => [entry.id, entry.name]));
        const remove = text => text.replace(/(^|\s)@([^\s@，。！？、：；,!?;:]+)/gu, (full, space, token) => names.has(token) ? space : full);
        prefix = remove(prefix); suffix = remove(suffix);
      }
      const token = "@" + item.name + " ";
      input.value = prefix + token + suffix;
      input.focus(); input.setSelectionRange(prefix.length + token.length, prefix.length + token.length);
      dismissed = true; close();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.addEventListener("input", () => { dismissed = false; active = 0; refresh(); onChange(); });
    input.addEventListener("click", () => { dismissed = false; refresh(); });
    input.addEventListener("focus", refresh);
    input.addEventListener("blur", close);
    input.addEventListener("keydown", event => {
      if (menu.hidden || event.isComposing) return;
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault(); active = (active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length; refresh();
      } else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault(); choose(active);
      } else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismissed = true; close(); }
    });
    window.addEventListener("language-change", refresh);
    async function load() {
      try {
        const response = await fetch("/api/agent/catalog");
        if (!response.ok) throw Error("catalog");
        const catalog = await response.json();
        entries = [...catalog.agents.map(item => ({ ...item, kind: "agent" })), ...catalog.styles.map(item => ({ ...item, kind: "style" }))];
        refresh(); onChange();
      } catch { close(); } // Plain text chat still works if the catalog is unavailable.
    }
    load();
    return { selection, refresh, close };
  }
  return { mount };
})();
