const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const path = require("node:path");
const context = { window: {} };
vm.runInNewContext(
  readFileSync(
    path.join(__dirname, "../../studio/static/layout-state.js"),
    "utf8",
  ),
  context,
);
const model = context.window.StudioLayoutState;
test("layout persistence validates order, dimensions, visibility and legacy migration", () => {
  const state = model.normalize({
    version: 1,
    order: ["chat", "editor", "inspector", "library"],
    widths: { chat: 600, library: -5 },
    visible: { preview: false, timeline: false },
    timelineHeight: 9999,
    timelinePosition: "top",
    focused: true,
  });
  assert.equal(state.order[0], "chat");
  assert.equal(state.widths.chat, 600);
  assert.equal(state.widths.library, 140);
  assert.equal(state.visible.preview, true);
  assert.equal(state.timelineHeight, 800);
  assert.equal(state.timelinePosition, "top");
  const saved = JSON.stringify(state);
  assert.equal(JSON.stringify(model.load({ getItem: () => saved })), saved);
  assert.equal(model.normalize({ version: 99 }).widths.chat, 460);
  assert.equal(model.load({ getItem: () => "{bad" }).widths.chat, 460);
  assert.equal(
    model.normalize({
      version: 1,
      order: ["chat", "chat", "editor", "library"],
    }).order[0],
    "library",
  );
  const legacy = {
    "magentic-chat-width": "550",
    "magentic-chat-open": "0",
    "magentic-chat-focus": "1",
  };
  const migrated = model.load({ getItem: (key) => legacy[key] || null });
  assert.equal(migrated.widths.chat, 550);
  assert.equal(migrated.visible.chat, false);
  assert.equal(migrated.focused, true);
});
test("workspaces validate independently and migrate the previous layout", () => {
  assert.equal(model.loadWorkspaces({ getItem: () => null }).home, true);
  assert.equal(model.loadWorkspaces({ getItem() { throw Error("blocked"); } }).home, true);
  const storage = {
    getItem: (key) =>
      key === model.KEY
        ? JSON.stringify({ ...model.defaults(), widths: { chat: 620 } })
        : null,
  };
  const migrated = model.loadWorkspaces(storage);
  assert.equal(migrated.layouts.edit.widths.chat, 620);
  assert.equal(migrated.home, false);
  assert.equal(migrated.layouts.create.visible.timeline, false);
  assert.equal(migrated.layouts.sound.activeTab, "inspector");
  migrated.active = "generate";
  migrated.layouts.generate.widths.chat = 580;
  const restored = model.loadWorkspaces({
    getItem: (key) =>
      key === model.WORKSPACES_KEY ? JSON.stringify(migrated) : null,
  });
  assert.equal(restored.active, "generate");
  assert.equal(restored.layouts.generate.widths.chat, 580);
  assert.equal(restored.layouts.create.widths.chat, 460);
  const previous = { ...migrated }; delete previous.home;
  assert.equal(model.loadWorkspaces({ getItem: () => JSON.stringify(previous) }).home, false);
  migrated.home = true;
  assert.equal(model.loadWorkspaces({ getItem: () => JSON.stringify(migrated) }).home, true);
});
