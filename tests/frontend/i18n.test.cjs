/** Translation contracts: source coverage, formatting, fallback, and escaping. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");
const root = path.join(__dirname, "../../studio/static");
function load({
  language = "en-US",
  saved = null,
  storageThrows = false,
} = {}) {
  const store = new Map(saved ? [["magentic.locale", saved]] : []),
    events = [];
  const context = {
    window: { dispatchEvent: (e) => events.push(e) },
    navigator: { language },
    CustomEvent: class {
      constructor(type, opts) {
        this.type = type;
        this.detail = opts.detail;
      }
    },
    localStorage: {
      getItem: (k) => {
        if (storageThrows) throw Error();
        return store.get(k);
      },
      setItem: (k, v) => {
        if (storageThrows) throw Error();
        store.set(k, v);
      },
    },
    document: {
      querySelectorAll: () => [],
      documentElement: {},
      getElementById: () => ({ addEventListener() {} }),
    },
  };
  for (const file of ["locales.js", "i18n.js"])
    vm.runInNewContext(fs.readFileSync(path.join(root, file), "utf8"), context);
  return { ...context, i18n: context.window.StudioI18n, store, events };
}
test("every authored UI key has English with identical placeholders", () => {
  const { window } = load(),
    catalog = window.StudioMessages.en;
  const placeholders = (s) =>
    [...s.matchAll(/\{\d+\}/g)].map((x) => x[0]).sort();
  for (const [key, value] of Object.entries(catalog)) {
    assert.ok(value.trim(), key);
    assert.deepEqual(placeholders(key), placeholders(value), key);
  }
  for (const file of fs
    .readdirSync(root)
    .filter(
      (f) => f.endsWith(".js") && !["locales.js", "i18n.js"].includes(f),
    )) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    for (const match of source.matchAll(
      /StudioI18n\.(?:t|html)\(("(?:[^"\\]|\\.)*")/g,
    )) {
      const key = JSON.parse(match[1]);
      if (/\p{Script=Han}/u.test(key))
        assert.ok(Object.hasOwn(catalog, key), `${file}: ${key}`);
    }
  }
  const source = fs.readFileSync(path.join(root, "index.html"), "utf8");
  for (const match of source.matchAll(
    /data-i18n(?:-(?:title|placeholder|aria-label|alt))?="([^"]+)"/g,
  )) {
    const key = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&#10;/g, "\n")
      .replace(/&amp;/g, "&");
    assert.ok(Object.hasOwn(catalog, key), key);
  }
});
test("Chinese default, explicit preferences and unavailable storage", () => {
  assert.equal(load({ language: "zh-TW" }).i18n.locale, "zh-CN");
  assert.equal(load({ language: "fr-FR" }).i18n.locale, "zh-CN");
  assert.equal(load({ language: "en-US" }).i18n.locale, "zh-CN");
  assert.equal(load({ saved: "en" }).i18n.locale, "en");
  const c = load({ saved: "zh-CN" });
  assert.equal(c.i18n.t("生成"), "生成");
  c.i18n.setLocale("en");
  assert.equal(c.store.get("magentic.locale"), "en");
  assert.equal(c.document.documentElement.lang, "en");
  assert.equal(c.events.length, 1);
  assert.equal(load({ storageThrows: true }).i18n.t("生成"), "生成");
  assert.equal(c.i18n.t("Unknown plugin copy"), "Unknown plugin copy");
});
test("translated HTML escapes authored literals and preserves explicitly escaped params", () => {
  const { i18n, window } = load({ saved: "en" });
  window.StudioMessages.en["测试 {0}"] = '<script> & " {0}';
  assert.equal(
    i18n.html("测试 {0}", ["&lt;user&gt;"]),
    "&lt;script&gt; &amp; &quot; &lt;user&gt;",
  );
  assert.equal(i18n.t("{0} 秒", ["{1}"]), "{" + "1}s");
  assert.equal(
    i18n.t("供应商返回 HTTP 401：密钥无效或未提供"),
    "Provider returned HTTP 401: Invalid or missing API key",
  );
});
