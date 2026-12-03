"use strict";

/** UI-only localization. Project text, model output and plugin data stay verbatim. */
window.StudioI18n = (() => {
  const storageKey = "shapemove.locale";
  const normalize = (value) =>
    /^zh(?:-|$)/i.test(value || "") ? "zh-CN" : "en";
  let locale;
  try {
    locale = localStorage.getItem(storageKey);
  } catch {
    /* Private browsing. */
  }
  locale =
    locale === "en" || locale === "zh-CN"
      ? locale
      : normalize(navigator.language);
  const escape = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  function message(key) {
    if (locale !== "en") return key;
    if (Object.hasOwn(window.StudioMessages.en, key))
      return window.StudioMessages.en[key];
    // Narrow patterns for server-authored messages. Never scan or rewrite content.
    let match = /^供应商返回 HTTP (\d+)：(.+)$/.exec(key);
    if (match) return t("供应商返回 HTTP {0}：{1}", [match[1], t(match[2])]);
    match =
      /^共(\d+)项，将占用生成队列。视频新结果保留为候选，不替换已采用版本；对白生成会更新对应音轨。$/.exec(
        key,
      );
    if (match)
      return t(
        "共{0}项，将占用生成队列。视频新结果保留为候选，不替换已采用版本；对白生成会更新对应音轨。",
        [match[1]],
      );
    return key;
  }
  function interpolate(key, params, encode) {
    // Encode authored literal segments only. HTML callers explicitly escape their
    // untrusted params; some params intentionally contain authored markup.
    return message(key)
      .split(/(\{\d+\})/)
      .map((part) => {
        const match = /^\{(\d+)\}$/.exec(part);
        return match ? String(params[Number(match[1])] ?? part) : encode(part);
      })
      .join("");
  }
  const t = (key, params = []) => interpolate(key, params, (value) => value);
  const html = (key, params = []) => interpolate(key, params, escape);
  function apply(root = document) {
    for (const node of root.querySelectorAll("[data-i18n]"))
      node.textContent = t(node.dataset.i18n);
    for (const attr of ["title", "placeholder", "aria-label", "alt"]) {
      for (const node of root.querySelectorAll(`[data-i18n-${attr}]`))
        node.setAttribute(attr, t(node.getAttribute(`data-i18n-${attr}`)));
    }
    document.documentElement.lang = locale;
    const select = document.getElementById("languageSelect");
    if (select) select.value = locale;
  }
  function setLocale(value) {
    if (!["zh-CN", "en"].includes(value) || value === locale) return;
    locale = value;
    try {
      localStorage.setItem(storageKey, locale);
    } catch {
      /* In-memory switch still works. */
    }
    apply();
    window.dispatchEvent(
      new CustomEvent("language-change", { detail: { locale } }),
    );
  }
  /** Repaint authored form labels while retaining all in-memory edits and keys.
   * Values never leave memory or enter browser storage. Render must be synchronous.
   */
  function preserve(root, render) {
    const controls = () => [...root.querySelectorAll("input,textarea,select")];
    const active = document.activeElement;
    const values = controls().map((node) => ({
      value: node.value,
      checked: node.checked,
      active: node === active,
      start: node.selectionStart,
      end: node.selectionEnd,
      scroll: node.scrollTop,
    }));
    render();
    controls().forEach((node, index) => {
      const saved = values[index];
      if (!saved || node.type === "file") return;
      node.value = saved.value;
      if (["checkbox", "radio"].includes(node.type))
        node.checked = saved.checked;
      if (saved.active) {
        node.focus({ preventScroll: true });
        if (saved.start !== null && saved.start !== undefined)
          node.setSelectionRange(saved.start, saved.end);
      }
      node.scrollTop = saved.scroll;
    });
  }
  apply();
  document
    .getElementById("languageSelect")
    .addEventListener("change", (event) => setLocale(event.target.value));
  return {
    t,
    html,
    apply,
    setLocale,
    preserve,
    get locale() {
      return locale;
    },
  };
})();
