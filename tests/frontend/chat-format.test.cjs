const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const path = require("node:path");
const context = { window: {} };
vm.runInNewContext(
  readFileSync(
    path.join(__dirname, "../../studio/static/chat-format.js"),
    "utf8",
  ),
  context,
);
const render = context.window.StudioChatFormat.render;

test("assistant text renders readable paragraphs, lists and code without model HTML", () => {
  const html = render(
    '## 故事方案\n\n**伏笔**在这里。\n\n1. 开场\n2. 回收\n\n```js\n<img onerror="bad">\n```',
  );
  assert.ok(html.includes("<h4>故事方案</h4>"));
  assert.ok(html.includes("<strong>伏笔</strong>"));
  assert.ok(html.includes("<ol><li>开场</li><li>回收</li></ol>"));
  assert.ok(html.includes("&lt;img onerror=&quot;bad&quot;&gt;"));
  assert.ok(!html.includes("<img"));
  assert.equal(render("`**literal**`"), "<p><code>**literal**</code></p>");
  assert.ok(render("<script>alert(1)</script>").includes("&lt;script&gt;"));
  assert.ok(
    render("```\nunfinished").includes("<pre><code>unfinished</code></pre>"),
  );
});
