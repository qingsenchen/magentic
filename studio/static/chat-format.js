"use strict";

/** Small text-only Markdown renderer. Escape first; never interpret model HTML. */
window.StudioChatFormat = (() => {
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
  function inline(text) {
    // Keep code spans literal so their contents cannot become links or emphasis.
    return text
      .split(/(`[^`]+`)/g)
      .map((part) => {
        if (part.startsWith("`") && part.endsWith("`"))
          return `<code>${escape(part.slice(1, -1))}</code>`;
        return escape(part).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      })
      .join("");
  }
  function render(text, { headingLevels = false } = {}) {
    const lines = String(text ?? "")
      .replace(/\r\n/g, "\n")
      .split("\n");
    let output = "",
      paragraph = [],
      list = null,
      code = null;
    function flushParagraph() {
      if (paragraph.length)
        output += `<p>${paragraph.map(inline).join("<br>")}</p>`;
      paragraph = [];
    }
    function closeList() {
      if (list) output += `</${list}>`;
      list = null;
    }
    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        flushParagraph();
        closeList();
        if (code === null) code = [];
        else {
          output += `<pre><code>${escape(code.join("\n"))}</code></pre>`;
          code = null;
        }
        continue;
      }
      if (code !== null) {
        code.push(line);
        continue;
      }
      if (!line.trim()) {
        flushParagraph();
        closeList();
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flushParagraph();
        closeList();
        const level = headingLevels ? heading[1].length : 4;
        output += `<h${level}>${inline(heading[2])}</h${level}>`;
        continue;
      }
      const item = line.match(/^\s*(?:([-*])|\d+[.)])\s+(.+)$/);
      if (item) {
        flushParagraph();
        const kind = item[1] ? "ul" : "ol";
        if (kind !== list) {
          closeList();
          list = kind;
          output += `<${list}>`;
        }
        output += `<li>${inline(item[2])}</li>`;
        continue;
      }
      closeList();
      paragraph.push(line);
    }
    flushParagraph();
    closeList();
    if (code !== null)
      output += `<pre><code>${escape(code.join("\n"))}</code></pre>`;
    return output;
  }
  return { render };
})();
