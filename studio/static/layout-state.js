"use strict";

/** Versioned, validated layout preferences. Independent of DOM and project data. */
window.StudioLayoutState = (() => {
  const KEY = "shapemove-workspace-layout-v1";
  const panels = ["library", "editor", "inspector", "chat"];
  const defaults = () => ({
    version: 1,
    order: [...panels],
    widths: { library: 190, inspector: 290, chat: 460 },
    visible: {
      library: true,
      inspector: false,
      chat: true,
      preview: true,
      timeline: true,
    },
    timelineHeight: 334,
    timelinePosition: "bottom",
    focused: false,
  });
  function normalize(input) {
    const state = defaults();
    if (!input || input.version !== 1) return state;
    if (
      Array.isArray(input.order) &&
      input.order.length === 4 &&
      new Set(input.order).size === 4 &&
      input.order.every((id) => panels.includes(id))
    )
      state.order = [...input.order];
    for (const id of ["library", "inspector", "chat"]) {
      const value = input.widths?.[id];
      if (Number.isFinite(value))
        state.widths[id] = Math.max(
          id === "chat" ? 300 : 140,
          Math.min(1000, value),
        );
    }
    for (const id of Object.keys(state.visible))
      if (typeof input.visible?.[id] === "boolean")
        state.visible[id] = input.visible[id];
    if (!state.visible.preview && !state.visible.timeline)
      state.visible.preview = true;
    if (Number.isFinite(input.timelineHeight))
      state.timelineHeight = Math.max(180, Math.min(800, input.timelineHeight));
    if (["top", "bottom"].includes(input.timelinePosition))
      state.timelinePosition = input.timelinePosition;
    if (typeof input.focused === "boolean") state.focused = input.focused;
    return state;
  }
  function load(storage) {
    try {
      const saved = storage.getItem(KEY);
      if (saved) return normalize(JSON.parse(saved));
      const state = defaults();
      const width = Number(storage.getItem("shapemove-chat-width"));
      if (width > 0) state.widths.chat = width;
      state.visible.chat = storage.getItem("shapemove-chat-open") !== "0";
      state.focused = storage.getItem("shapemove-chat-focus") === "1";
      return normalize(state);
    } catch {
      return defaults();
    }
  }
  return { KEY, defaults, normalize, load };
})();
