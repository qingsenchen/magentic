"use strict";

/** Shared script editor. The workspace and approval form own their saved values. */
window.StudioMarkdownEditor = (() => {
  function mount(root, { value = "", onChange = () => {}, title = "故事 / 剧本", placeholder = "用 Markdown 编写故事、剧本或制作说明，自由组织内容。", maxLength = 100000 } = {}) {
    const t = window.StudioI18n;
    root.classList.add("markdown-editor");
    root.innerHTML = `<div class="markdown-toolbar"><span>${t.html("故事 / 剧本")}</span><div role="group" aria-label="${t.html("Markdown 格式")}"><button type="button" class="button small" data-format="heading" aria-label="${t.html("标题")}">H</button><button type="button" class="button small" data-format="bold" aria-label="${t.html("粗体")}"><b>B</b></button><button type="button" class="button small" data-format="list" aria-label="${t.html("列表")}">☷</button><button type="button" class="button small" data-format="code" aria-label="${t.html("行内代码")}">&lt;/&gt;</button></div><button type="button" class="button small markdown-toggle" aria-pressed="false">${t.html("预览")}</button></div><textarea class="markdown-source" maxlength="100000" spellcheck="false" aria-label="${t.html("Markdown 文稿")}" placeholder="${t.html("用 Markdown 编写故事、剧本或制作说明，自由组织内容。")}"></textarea><div class="markdown-preview chat-prose" hidden></div><div class="markdown-footer"><span>Markdown</span><span class="markdown-count"></span></div>`;
    const input = root.querySelector("textarea");
    root.querySelector(".markdown-toolbar > span").textContent = t.t(title);
    input.setAttribute("aria-label", t.t(title));
    input.placeholder = t.t(placeholder);
    input.maxLength = maxLength;
    const preview = root.querySelector(".markdown-preview");
    const toggle = root.querySelector(".markdown-toggle");
    let showingPreview = false;
    function refresh() {
      root.querySelector(".markdown-count").textContent = t.t("{0} 字", [input.value.length]);
      preview.innerHTML = window.StudioChatFormat.render(input.value, { headingLevels: true });
    }
    input.value = value;
    input.oninput = () => { refresh(); onChange(input.value); };
    function format(kind) {
      if (input.disabled) return;
      const start = input.selectionStart, end = input.selectionEnd;
      const selected = input.value.slice(start, end);
      const [before, after] = ({ heading: ["## ", ""], bold: ["**", "**"], list: ["- ", ""], code: ["`", "`"] })[kind];
      const prefix = ["heading", "list"].includes(kind) && start && input.value[start - 1] !== "\n" ? "\n" : "";
      input.setRangeText(prefix + before + selected + after, start, end, "end");
      input.focus();
      input.setSelectionRange(start + prefix.length + before.length, start + prefix.length + before.length + selected.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    root.querySelectorAll("[data-format]").forEach(button => button.onclick = () => format(button.dataset.format));
    input.onkeydown = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault(); format("bold");
      }
    };
    toggle.onclick = () => {
      showingPreview = !showingPreview;
      input.hidden = showingPreview;
      preview.hidden = !showingPreview;
      toggle.textContent = t.t(showingPreview ? "编辑" : "预览");
      toggle.setAttribute("aria-pressed", String(showingPreview));
      root.querySelectorAll("[data-format]").forEach(button => button.hidden = showingPreview);
      refresh();
    };
    refresh();
    return {
      input,
      update(text, locked = false) {
        if (document.activeElement !== input && input.value !== text) { input.value = text; refresh(); }
        input.disabled = locked;
        root.querySelectorAll("[data-format]").forEach(button => button.disabled = locked);
      },
    };
  }
  return { mount };
})();
