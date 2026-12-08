"use strict";

/** Desktop preferences survive the random loopback port. Web remains localStorage.
 * Only layout/language/project keys are persisted; never serialize form drafts.
 */
(() => {
  const saved = window.StudioDesktopPreferences;
  if (!saved) return;
  const keys = ["magentic.locale", "magentic-workspace-layout-v1", "magentic-workspaces-v2", "story-project", "magentic.timeline-scale", "omni-project-tabs", "omni-image-chat"];
  try {
    for (const key of keys) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  } catch { return; }
  let previous = JSON.stringify(saved), writing = false;
  async function flush() {
    if (writing) return;
    const values = {};
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null) values[key] = value;
    }
    const body = JSON.stringify(values);
    if (body === previous) return;
    writing = true;
    try {
      const response = await fetch("/api/desktop/preferences", {method: "PUT", headers: {"Content-Type": "application/json"}, body});
      if (response.ok) previous = body;
    } finally { writing = false; }
  }
  setInterval(() => flush().catch(() => {}), 500);
  window.addEventListener("language-change", () => flush().catch(() => {}));
  window.addEventListener("pagehide", () => {
    const values = {};
    for (const key of keys) { const value = localStorage.getItem(key); if (value !== null) values[key] = value; }
    fetch("/api/desktop/preferences", {method: "PUT", keepalive: true, headers: {"Content-Type": "application/json"}, body: JSON.stringify(values)}).catch(() => {});
  });
})();
