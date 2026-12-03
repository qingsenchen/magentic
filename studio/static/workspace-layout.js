"use strict";

/** Workspace docking, splitters and persistence. No media or chat state mutations. */
window.StudioWorkspaceLayout = (() => {
  const el = (id) => document.getElementById(id);
  const workspace = document.querySelector(".workspace");
  const editor = document.querySelector(".editor");
  const nodes = {
    library: document.querySelector(".library"),
    editor,
    inspector: document.querySelector(".inspector"),
    chat: el("aiPanel"),
  };
  const names = {
    library: "分镜列表",
    editor: "预览与时间线",
    inspector: "片段设置",
    chat: "AI 对话",
  };
  const model = window.StudioLayoutState;
  // Access itself may throw when the browser blocks site storage.
  let storage;
  try {
    storage = window.localStorage;
  } catch {}
  let state = model.load(storage),
    drag = null;
  const handles = { chat: el("chatResizer") };
  function save() {
    try {
      storage.setItem(model.KEY, JSON.stringify(state));
      el("layoutSaveStatus").textContent = "布局已自动保存到此浏览器";
    } catch {
      el("layoutSaveStatus").textContent = "浏览器无法保存布局";
    }
  }
  function effective() {
    if (state.focused && state.visible.chat) return ["chat"];
    return state.order.filter(
      (id) =>
        id === "editor" ||
        (state.visible[id] &&
          !(id === "library" && innerWidth <= 1100 && innerWidth > 760)),
    );
  }
  function render() {
    const ids = effective(),
      mobile = innerWidth <= 760,
      focus = state.focused && state.visible.chat;
    workspace.classList.add("dynamic-layout");
    workspace.classList.toggle("chat-hidden", !state.visible.chat);
    workspace.classList.toggle("chat-focused", focus);
    workspace.classList.remove("chat-with-inspector");
    workspace.classList.toggle(
      "timeline-top",
      state.timelinePosition === "top",
    );
    workspace.classList.toggle("preview-hidden", !state.visible.preview);
    workspace.classList.toggle("timeline-hidden", !state.visible.timeline);
    let widths = { ...state.widths };
    if (!mobile && !focus) {
      const side = ids.filter((id) => id !== "editor");
      const budget = Math.max(0, innerWidth - 54 - 260);
      const requested = side.reduce((sum, id) => sum + widths[id], 0);
      if (requested > budget)
        side.forEach((id) => {
          widths[id] = Math.floor((widths[id] * budget) / requested);
        });
    }
    workspace.style.gridTemplateColumns = focus
      ? "54px minmax(0,1fr)"
      : "54px " +
        ids
          .map((id) => (id === "editor" ? "minmax(0,1fr)" : `${widths[id]}px`))
          .join(" ");
    workspace.style.setProperty("--chat-width", `${widths.chat}px`);
    const maxTimeline = Math.max(180, workspace.clientHeight - 200);
    editor.style.setProperty(
      "--timeline-height",
      `${Math.min(state.timelineHeight, maxTimeline)}px`,
    );
    for (const [id, node] of Object.entries(nodes)) {
      const index = ids.indexOf(id),
        visible = index !== -1;
      node.hidden = !visible;
      node.style.gridColumn = String(index + 2);
      node.style.gridRow = "1";
      node.style.order = String(index);
      if (handles[id]) {
        const before = index < ids.indexOf("editor");
        handles[id].classList.toggle("on-right", before);
        handles[id].hidden = mobile || focus || !visible;
        handles[id].setAttribute(
          "aria-valuenow",
          String(Math.round(widths[id])),
        );
        handles[id].setAttribute(
          "aria-valuemin",
          id === "chat" ? "300" : "140",
        );
        handles[id].setAttribute("aria-valuemax", "1000");
      }
    }
    el("toggleChat").setAttribute("aria-expanded", String(state.visible.chat));
    el("focusChat").textContent = focus ? "返回剪辑 ↙" : "展开对话 ↗";
    el("focusChat").setAttribute("aria-pressed", String(focus));
    el("chatInspector").setAttribute(
      "aria-pressed",
      String(state.visible.inspector),
    );
    el("chatInspector").hidden = focus;
    el("timelineResizer").hidden =
      mobile || focus || !state.visible.preview || !state.visible.timeline;
    el("timelineResizer").setAttribute(
      "aria-valuenow",
      String(Math.min(state.timelineHeight, maxTimeline)),
    );
    el("timelineResizer").setAttribute("aria-valuemin", "180");
    el("timelineResizer").setAttribute(
      "aria-valuemax",
      String(Math.min(800, maxTimeline)),
    );
    syncSettings();
  }
  function update(change) {
    change(state);
    state = model.normalize(state);
    render();
    save();
  }
  function toggle(open) {
    update((s) => {
      s.visible.chat = open;
      if (!open) s.visible.inspector = true;
    });
  }
  function setFocus(value) {
    update((s) => {
      s.focused = value;
      s.visible.chat = true;
    });
    el("chatInput").focus({ preventScroll: true });
  }
  function syncSettings() {
    el("layoutPanels").innerHTML = state.order
      .map(
        (id, index) =>
          `<div class="layout-panel-row"><span>${names[id]}</span>${id === "editor" ? '<span class="field-hint">主工作区</span>' : `<label><input type="checkbox" data-layout-visible="${id}" ${state.visible[id] ? "checked" : ""}> 显示</label>`}<button class="icon-button" data-layout-move="${id}" data-direction="-1" ${index === 0 ? "disabled" : ""} aria-label="${names[id]}向左移动">←</button><button class="icon-button" data-layout-move="${id}" data-direction="1" ${index === 3 ? "disabled" : ""} aria-label="${names[id]}向右移动">→</button></div>`,
      )
      .join("");
    for (const id of ["preview", "timeline"])
      el(`layout-${id}`).checked = state.visible[id];
    el("layoutTimelinePosition").value = state.timelinePosition;
  }
  function resize(id, delta, initial) {
    if (id === "timeline")
      state.timelineHeight = Math.max(180, Math.min(800, initial + delta));
    else
      state.widths[id] = Math.max(
        id === "chat" ? 300 : 140,
        Math.min(1000, initial + delta),
      );
    render();
  }
  function bindHandle(id, handle) {
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || innerWidth <= 760) return;
      const ids = effective(),
        sign =
          id === "timeline"
            ? state.timelinePosition === "top"
              ? 1
              : -1
            : ids.indexOf(id) < ids.indexOf("editor")
              ? 1
              : -1;
      const initial =
        id === "timeline"
          ? document.querySelector(".timeline-section").getBoundingClientRect()
              .height
          : nodes[id].getBoundingClientRect().width;
      drag = {
        id,
        initial,
        sign,
        start: id === "timeline" ? event.clientY : event.clientX,
      };
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add("resizing-workspace");
      event.preventDefault();
    });
    handle.addEventListener("pointermove", (event) => {
      if (drag?.id !== id) return;
      resize(
        id,
        ((id === "timeline" ? event.clientY : event.clientX) - drag.start) *
          drag.sign,
        drag.initial,
      );
    });
    function finish() {
      if (drag?.id !== id) return;
      drag = null;
      document.body.classList.remove("resizing-workspace");
      save();
    }
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
      handle.addEventListener(event, finish);
    handle.addEventListener("dblclick", () =>
      update((s) => {
        if (id === "timeline") s.timelineHeight = 334;
        else s.widths[id] = model.defaults().widths[id];
      }),
    );
    handle.addEventListener("keydown", (event) => {
      const horizontal = id !== "timeline",
        keys = horizontal
          ? ["ArrowLeft", "ArrowRight"]
          : ["ArrowUp", "ArrowDown"];
      if (!keys.includes(event.key) && !["Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      if (["Home", "End"].includes(event.key)) {
        update((s) => {
          if (id === "timeline")
            s.timelineHeight = event.key === "Home" ? 180 : 800;
          else
            s.widths[id] =
              event.key === "Home" ? (id === "chat" ? 300 : 140) : 1000;
        });
        return;
      }
      const ids = effective(),
        sign =
          id === "timeline"
            ? state.timelinePosition === "top"
              ? 1
              : -1
            : ids.indexOf(id) < ids.indexOf("editor")
              ? 1
              : -1;
      resize(
        id,
        (event.key === keys[0] ? -24 : 24) * sign,
        id === "timeline" ? state.timelineHeight : state.widths[id],
      );
      save();
    });
  }
  for (const id of ["library", "inspector"]) {
    const handle = document.createElement("div");
    handle.className = "workspace-resizer";
    handle.id = `${id}Resizer`;
    handle.role = "separator";
    handle.tabIndex = 0;
    handle.setAttribute("aria-label", `调整${names[id]}宽度`);
    handle.setAttribute("aria-orientation", "vertical");
    nodes[id].append(handle);
    handles[id] = handle;
  }
  for (const [id, handle] of Object.entries(handles)) bindHandle(id, handle);
  bindHandle("timeline", el("timelineResizer"));
  el("openLayout").onclick = () => {
    syncSettings();
    el("layoutDialog").showModal();
  };
  el("layoutPanels").onclick = (event) => {
    const button = event.target.closest("[data-layout-move]");
    if (!button) return;
    update((s) => {
      const index = s.order.indexOf(button.dataset.layoutMove),
        next = index + Number(button.dataset.direction);
      if (next >= 0 && next < 4)
        [s.order[index], s.order[next]] = [s.order[next], s.order[index]];
    });
  };
  el("layoutPanels").onchange = (event) => {
    const id = event.target.dataset.layoutVisible;
    if (id)
      update((s) => {
        s.visible[id] = event.target.checked;
      });
  };
  for (const id of ["preview", "timeline"])
    el(`layout-${id}`).onchange = () =>
      update((s) => {
        s.visible[id] = el(`layout-${id}`).checked;
        if (!s.visible.preview && !s.visible.timeline)
          s.visible[id === "preview" ? "timeline" : "preview"] = true;
      });
  el("layoutTimelinePosition").onchange = () =>
    update((s) => {
      s.timelinePosition = el("layoutTimelinePosition").value;
    });
  el("resetLayout").onclick = () => {
    state = model.defaults();
    render();
    save();
  };
  el("layoutPresets").onclick = (event) => {
    const preset = event.target.dataset.layoutPreset;
    if (!preset) return;
    update((s) => {
      s.focused = preset === "chat";
      s.visible.chat = preset !== "edit";
      s.visible.inspector = preset === "edit";
      s.visible.library = true;
      s.visible.preview = true;
      s.visible.timeline = true;
      s.order = [...model.defaults().order];
    });
  };
  el("focusChat").onclick = () => setFocus(!state.focused);
  el("chatInspector").onclick = () =>
    update((s) => {
      s.visible.inspector = !s.visible.inspector;
    });
  window.addEventListener("workspace-inspector", () =>
    update((s) => {
      s.visible.inspector = true;
      s.focused = false;
    }),
  );
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      state.focused &&
      state.visible.chat &&
      !document.querySelector("dialog[open]")
    )
      setFocus(false);
  });
  window.addEventListener("resize", render);
  render();
  return { toggle, setFocus };
})();
