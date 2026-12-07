"use strict";

/** Versioned, validated layout preferences. Independent of DOM and project data. */
window.StudioLayoutState = (() => {
  const KEY = "magentic-workspace-layout-v1";
  const WORKSPACES_KEY = "magentic-workspaces-v2";
  const MODES = ["create", "edit"];
  const resolveMode = mode => ["generate", "sound", "studio"].includes(mode) ? "edit" : mode;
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
    docked: true,
    activeTab: "chat",
    libraryTab: "story",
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
    if (typeof input.docked === "boolean") state.docked = input.docked;
    if (["chat", "inspector"].includes(input.activeTab))
      state.activeTab = input.activeTab;
    if (["story", "media", "assets"].includes(input.libraryTab))
      state.libraryTab = input.libraryTab;
    return state;
  }
  function load(storage) {
    try {
      const saved = storage.getItem(KEY);
      if (saved) return normalize(JSON.parse(saved));
      const state = defaults();
      const width = Number(storage.getItem("magentic-chat-width"));
      if (width > 0) state.widths.chat = width;
      state.visible.chat = storage.getItem("magentic-chat-open") !== "0";
      state.focused = storage.getItem("magentic-chat-focus") === "1";
      return normalize(state);
    } catch {
      return defaults();
    }
  }
  function modeDefault(mode) {
    const state = defaults();
    state.widths.library = 210;
    if (mode === "create") state.visible.timeline = false;
    if (resolveMode(mode) === "edit") state.libraryTab = "media";
    return state;
  }
  function loadWorkspaces(storage) {
    const result = { version: 2, active: "edit", home: true, page: "workspace", layouts: {} };
    for (const mode of MODES) result.layouts[mode] = modeDefault(mode);
    try {
      const saved = JSON.parse(storage.getItem(WORKSPACES_KEY) || "null");
      if (saved?.version === 2) {
        // Existing users keep their workspace; new installations start in chat.
        result.home = saved.home === true;
        if (["extensions", "models"].includes(saved.page)) result.page = saved.page;
        if (MODES.includes(resolveMode(saved.active))) result.active = resolveMode(saved.active);
        // A reverted unified-layout preview must reopen a supported workspace.
        if (saved.active === "studio") { result.active = "edit"; result.home = false; }
        for (const mode of MODES) {
          if (saved.layouts?.[mode]) {
            result.layouts[mode] = normalize(saved.layouts[mode]);
            if (result.layouts[mode].widths.library === 250)
              result.layouts[mode].widths.library = 210;
          }
        }
      } else if (
        storage.getItem(KEY) ||
        storage.getItem("magentic-chat-width")
      ) {
        result.layouts.edit = load(storage);
        result.layouts.edit.docked = false;
        result.home = false;
      }
    } catch {}
    return result;
  }
  return {
    KEY,
    WORKSPACES_KEY,
    MODES,
    resolveMode,
    defaults,
    normalize,
    load,
    modeDefault,
    loadWorkspaces,
  };
})();
