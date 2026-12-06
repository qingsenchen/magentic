// Injected by the desktop host, never served to Web clients. Tauri handles
// native drag, double-click zoom and undecorated-window edge resizing.
;(() => {
  const platform = "__MAGENTIC_WINDOW_PLATFORM__";
  if (!["macos", "windows", "linux"].includes(platform)) return;
  const icons = {
    minimize: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5h10"/></svg>',
    maximize: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5h9v9h-9z"/></svg>',
    restore: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5.5v-3h8v8h-3m-8-5h8v8h-8z"/></svg>',
    close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9"/></svg>',
  };
  const invoke = command => window.__TAURI_INTERNALS__.invoke("plugin:window|" + command, {label: "main"});
  function label(node, key) {
    node.setAttribute("data-i18n-title", key);
    node.setAttribute("data-i18n-aria-label", key);
    const text = window.StudioI18n?.t(key) || key;
    node.title = text;
    node.setAttribute("aria-label", text);
  }
  function addControls(header) {
    if (header.querySelector(".window-controls")) return;
    const controls = document.createElement("div");
    controls.className = "window-controls";
    controls.setAttribute("role", "group");
    controls.setAttribute("data-tauri-drag-region", "false");
    controls.setAttribute("data-i18n-aria-label", "窗口控制");
    controls.setAttribute("aria-label", window.StudioI18n?.t("窗口控制") || "窗口控制");
    let maximize;
    let maximized = false;
    let stateRequest = 0;
    let resizeFrame;
    async function refreshState() {
      const request = ++stateRequest;
      try {
        const value = await invoke("is_maximized");
        if (request !== stateRequest) return;
        maximized = value;
        document.documentElement.classList.toggle("window-maximized", maximized);
        maximize.innerHTML = icons[maximized ? "restore" : "maximize"];
        label(maximize, maximized ? "还原窗口" : "最大化");
      } catch (error) {
        console.error("Window state unavailable", error);
      }
    }
    for (const [action, key, command] of [
      ["minimize", "最小化", "minimize"],
      ["maximize", "最大化", "internal_toggle_maximize"],
      ["close", "关闭", "close"],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "window-control window-" + action;
      button.innerHTML = icons[action];
      label(button, key);
      if (action === "maximize") maximize = button;
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          // close() raises CloseRequested, including the existing busy-task
          // confirmation. Never destroy the window or exit directly from JS.
          await invoke(command);
          if (action === "maximize") await refreshState();
        } catch (error) {
          console.error("Window action failed", error);
        } finally {
          button.disabled = false;
        }
      });
      controls.append(button);
    }
    header.append(controls);
    window.addEventListener("resize", () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(refreshState);
    });
    window.addEventListener("focus", refreshState);
    refreshState();
  }
  function mount() {
    const header = document.querySelector("header.topbar");
    if (!header) return;
    document.documentElement.classList.add("desktop-chrome", "desktop-" + platform);
    if (platform !== "macos") {
      document.documentElement.classList.add("desktop-custom-chrome");
      addControls(header);
    }
    // Bare drag regions accept direct background clicks only. Descendant
    // controls, menus and editable fields keep their normal pointer behavior.
    for (const region of document.querySelectorAll(
      ".topbar, .topbar > .workspace-bar, .topbar .workspace-modes, " +
      ".topbar .dock-tabs, .topbar > .top-actions, " +
      ".topbar > .header-divider, .topbar > .save-state"
    )) region.setAttribute("data-tauri-drag-region", "");
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, {once: true});
  } else {
    mount();
  }
})();
