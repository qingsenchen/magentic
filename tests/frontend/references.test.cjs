/** Registry contract checks; DOM interaction is covered by the browser smoke test. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const path = require("node:path");

function loadRegistry() {
  const context = { window: {}, navigator: {language: "zh-CN"}, document: {
    querySelectorAll:()=>[], documentElement:{}, getElementById:()=>({addEventListener(){}})
  }};
  for(const file of ["locales.js","i18n.js"])vm.runInNewContext(readFileSync(path.join(__dirname,"../../studio/static",file),"utf8"),context);
  vm.runInNewContext(
    readFileSync(
      path.join(__dirname, "../../studio/static/references.js"),
      "utf8",
    ),
    context,
  );
  return context.window.StudioReferences;
}

test("type extensions reject duplicates, support disposal and escape untrusted labels", () => {
  const registry = loadRegistry();
  const adapter = {
    label: "<字幕>",
    locate: () => "one",
    resolve: () => ({ title: "one" }),
  };
  const dispose = registry.registerType("caption", adapter);
  assert.throws(() => registry.registerType("caption", adapter), /Duplicate/);
  const html = registry.markup(
    { kind: "caption", id: "one", title: "<img onerror=bad>" },
    { removable: true },
  );
  assert.ok(html.includes("&lt;字幕&gt;"));
  assert.ok(html.includes("&lt;img onerror=bad&gt;"));
  assert.ok(!html.includes("<img"));
  dispose();
  assert.doesNotThrow(() => registry.registerType("caption", adapter));
  assert.throws(
    () => registry.registerType("bad", { label: "bad" }),
    /require/,
  );
});
