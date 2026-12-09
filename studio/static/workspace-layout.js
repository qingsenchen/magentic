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
    get library() { return window.StudioI18n.t("故事与素材"); },
    get editor() { return window.StudioI18n.t("主工作区"); },
    get inspector() { return window.StudioI18n.t("片段设置"); },
    get chat() { return window.StudioI18n.t("AI 对话"); },
  };
  const model = window.StudioLayoutState;
  // Access itself may throw when the browser blocks site storage.
  let storage;
  try {
    storage = window.localStorage;
  } catch {}
  let workspaces = model.loadWorkspaces(storage);
  let imageChat = {visible:true,focused:false,width:340};
  try { const saved=JSON.parse(storage.getItem("omni-image-chat")||"{}");
    imageChat={visible:saved.visible!==false,focused:false,width:Math.max(300,Math.min(700,Number(saved.width)||340))};
  } catch {}
  let mode = workspaces.active;
  let projectKind = "video", auxiliaryReturn = "home";
  let state = workspaces.layouts[mode],
    drag = null;
  const handles = { chat: el("chatResizer") };
  function save() {
    try {
      workspaces.layouts[mode] = state;
      workspaces.active = mode;
      storage.setItem(model.WORKSPACES_KEY, JSON.stringify(workspaces));
      storage.setItem("omni-image-chat", JSON.stringify(imageChat));
      el("layoutSaveStatus").textContent = window.StudioI18n.t("布局已自动保存到此浏览器");
    } catch {
      el("layoutSaveStatus").textContent = window.StudioI18n.t("浏览器无法保存布局");
    }
  }
  function effective() {
    if (workspaces.page === "image") return imageChat.visible ? ["chat"] : [];
    if (["extensions","models","home","settings"].includes(workspaces.page)) return [];
    if (workspaces.home) return ["chat"];
    if (state.focused && state.visible.chat) return ["chat"];
    const activeDock = state.visible[state.activeTab]
      ? state.activeTab
      : state.visible.chat
        ? "chat"
        : "inspector";
    return state.order.filter(
      (id) =>
        id === "editor" ||
        (state.visible[id] &&
          (!state.docked ||
            !["chat", "inspector"].includes(id) ||
            id === activeDock)),
    );
  }

  let renderedPage=workspaces.page;
  function render() {
    if(renderedPage!==workspaces.page){
      const navigation=new CustomEvent('workspace-before-navigate',{cancelable:true,detail:{from:renderedPage,to:workspaces.page}});
      if(!window.dispatchEvent(navigation)){workspaces.page=renderedPage;return;}
      renderedPage=workspaces.page;
    }
    const extensions = ["extensions","models","home","image","settings"].includes(workspaces.page);
    const models = workspaces.page === "models";
    const settings = workspaces.page === "settings";
    document.body.classList.toggle('settings-open',settings);
    el('settingsWorkspace').hidden=!settings;
    el('navSettings').classList.toggle('active',settings);
    el('navSettings').setAttribute('aria-pressed',String(settings));
    const homePage = workspaces.page === "home", imagePage = workspaces.page === "image";
    document.body.classList.toggle("studio-home",homePage);
    document.body.classList.toggle("image-open",imagePage);
    el("projectHub").hidden=!homePage;
    el("imageWorkspace").hidden=!imagePage || imageChat.focused;
    el("navHome").classList.toggle("active",homePage);
    el("navHome").setAttribute("aria-pressed",String(homePage));
    el("workspaceModes").hidden=true;
    const ids = effective(),
      mobile = innerWidth <= 760,
      focus = imagePage ? imageChat.focused : !extensions && (workspaces.home || (state.focused && state.visible.chat));
    document.body.classList.toggle("chat-home", workspaces.home && !extensions);
    document.body.classList.toggle("extensions-open",workspaces.page === "extensions");
    document.body.classList.toggle("models-open", models);
    el("modelLibraryWorkspace").hidden = !models;
    el("navModels").classList.toggle("active", models);
    el("navModels").setAttribute("aria-pressed",String(models));
    el("extensionsWorkspace").hidden = workspaces.page !== "extensions";
    el("navExtensions").classList.toggle("active",workspaces.page === "extensions");
    el("navExtensions").setAttribute("aria-pressed", String(workspaces.page === "extensions"));
    el("navScenes").classList.toggle("active", !extensions || imagePage);
    el("navScenes").setAttribute("aria-pressed", String(!extensions || imagePage));
    const projectLabel=projectKind === "image" ? "图像编辑" : "分镜";
    el("navScenes").setAttribute("data-i18n-title",projectLabel);
    el("navScenes").setAttribute("data-i18n-aria-label",projectLabel);
    el("navScenes").title=window.StudioI18n.t(projectLabel);
    el("navScenes").setAttribute("aria-label",window.StudioI18n.t(projectLabel));
    el("returnConversation").hidden = workspaces.home;
    workspace.classList.add("dynamic-layout");
    document.body.dataset.workmode = mode;
    workspace.classList.toggle("dock-grouped", state.docked);
    workspace.dataset.libraryTab = state.libraryTab;
    el("dockTabs").hidden = extensions || !state.docked || focus;
    el("toggleChat").hidden = extensions && !imagePage;
    document.querySelectorAll("[data-dock-tab]").forEach((button) => {
      button.classList.toggle("selected", ids.includes(button.dataset.dockTab));
      button.setAttribute(
        "aria-pressed",
        String(ids.includes(button.dataset.dockTab)),
      );
    });
    document.querySelectorAll("[data-workspace]").forEach((button) => {
      button.classList.toggle("selected", !extensions && button.dataset.workspace === mode);
      button.setAttribute(
        "aria-pressed",
        String(!extensions && button.dataset.workspace === mode),
      );
    });
    workspace.classList.toggle("chat-hidden", imagePage ? !imageChat.visible : !extensions && !state.visible.chat && !workspaces.home);
    workspace.classList.toggle("chat-focused", focus);
    workspace.classList.remove("chat-with-inspector");
    workspace.classList.toggle(
      "timeline-top",
      state.timelinePosition === "top",
    );
    workspace.classList.toggle("preview-hidden", !state.visible.preview);
    workspace.classList.toggle("timeline-hidden", !state.visible.timeline);
    let widths = { ...state.widths };
    if(imagePage) widths.chat=Math.min(imageChat.width,Math.max(300,innerWidth-44-340));
    if (!mobile && !focus && !extensions) {
      const side = ids.filter((id) => id !== "editor");
      const budget = Math.max(0, innerWidth - 44 - 260);
      const requested = side.reduce((sum, id) => sum + widths[id], 0);
      if (requested > budget)
        side.forEach((id) => {
          widths[id] = Math.floor((widths[id] * budget) / requested);
        });
    }
    workspace.style.gridTemplateColumns = imagePage ? (focus ? "44px minmax(0,1fr)" : "44px minmax(0,1fr)" + (imageChat.visible ? ` ${widths.chat}px` : "")) : extensions ? "44px minmax(0,1fr)" : workspaces.home ? "minmax(0,1fr)" : focus
      ? "44px minmax(0,1fr)"
      : "44px " +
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
      node.style.gridColumn = String(imagePage && id==="chat" ? (focus ? 2 : 3) : index + (workspaces.home ? 1 : 2));
      node.style.gridRow = "1";
      node.style.order = String(index);
      if (handles[id]) {
        const before = !imagePage && index < ids.indexOf("editor");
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
    el("toggleChat").setAttribute("aria-expanded", String(imagePage ? imageChat.visible : state.visible.chat));
    el("focusChat").textContent = focus ? "↙" : "↗";
    el("focusChat").setAttribute("aria-label", window.StudioI18n.t(focus ? (imagePage ? "返回画布" : "返回剪辑 ↙") : "展开对话 ↗"));
    el("focusChat").title = window.StudioI18n.t(focus ? (imagePage ? "返回画布" : "返回剪辑 ↙") : "展开对话 ↗");
    el("focusChat").setAttribute("aria-pressed", String(focus));
    el("chatInspector").setAttribute(
      "aria-pressed",
      String(state.visible.inspector),
    );
    el("chatInspector").hidden = focus || imagePage;
    el("timelineResizer").hidden =
      extensions || mobile || focus || !state.visible.preview || !state.visible.timeline;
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
    window.dispatchEvent(
      new CustomEvent("workspace-layout", {
        detail: { mode, libraryTab: state.libraryTab, docked: state.docked, page: workspaces.page },
      }),
    );
  }
  function update(change) {
    change(state);
    state = model.normalize(state);
    render();
    save();
  }
  function toggle(open) {
    if(projectKind === "image") {workspaces.page="image";imageChat.visible=open;imageChat.focused=false;render();save();return;}
    if (open) workspaces.page = "workspace";
    if (workspaces.home && !open) { openWorkspace(mode); return; }
    update((s) => {
      s.visible.chat = open;
      if (open) s.activeTab = "chat";
      if (!open) {
        // Closing the docked sidebar should free the editor space.
        if (s.docked) s.visible.inspector = false;
        s.focused = false;
      }
    });
  }
  function setFocus(value) {
    if(projectKind === "image") {workspaces.page="image";imageChat.visible=true;imageChat.focused=value;render();save();el("chatInput").focus({preventScroll:true});return;}
    workspaces.page = "workspace";
    if (workspaces.home && !value) { openWorkspace(mode); return; }
    update((s) => {
      s.focused = value;
      s.visible.chat = true;
      s.activeTab = "chat";
    });
    el("chatInput").focus({ preventScroll: true });
  }
  function syncSettings() {
    el("layoutPanels").innerHTML = state.order
      .map(
        (id, index) =>
          `<div class="layout-panel-row"><span>${names[id]}</span>${id === "editor" ? `<span class="field-hint">${window.StudioI18n.html("主工作区")}</span>` : `<label><input type="checkbox" data-layout-visible="${id}" ${state.visible[id] ? "checked" : ""}>${window.StudioI18n.html(" 显示")}</label>`}<button class="icon-button" data-layout-move="${id}" data-direction="-1" ${index === 0 ? "disabled" : ""} aria-label="${window.StudioI18n.html("{0}向左移动", [names[id]])}">←</button><button class="icon-button" data-layout-move="${id}" data-direction="1" ${index === 3 ? "disabled" : ""} aria-label="${window.StudioI18n.html("{0}向右移动", [names[id]])}">→</button></div>`,
      )
      .join("");
    for (const id of ["preview", "timeline"])
      el(`layout-${id}`).checked = state.visible[id];
    el("layoutTimelinePosition").value = state.timelinePosition;
    el("layoutDocked").checked = state.docked;
  }
  function resize(id, delta, initial) {
    if(workspaces.page === "image" && id === "chat") {imageChat.width=Math.max(300,Math.min(700,initial+delta));render();return;}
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
    handle.addEventListener("dblclick", () => {
      if(workspaces.page === "image" && id === "chat") {imageChat.width=340;render();save();return;}
      update((s) => {
        if (id === "timeline") s.timelineHeight = 334;
        else s.widths[id] = model.defaults().widths[id];
      });
    });
    handle.addEventListener("keydown", (event) => {
      const horizontal = id !== "timeline",
        keys = horizontal
          ? ["ArrowLeft", "ArrowRight"]
          : ["ArrowUp", "ArrowDown"];
      if (!keys.includes(event.key) && !["Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      if (["Home", "End"].includes(event.key)) {
        if(workspaces.page === "image" && id === "chat") {imageChat.width=event.key === "Home" ? 300 : 700;render();save();return;}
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
        id === "timeline" ? state.timelineHeight : workspaces.page === "image" ? imageChat.width : state.widths[id],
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
    handle.setAttribute("aria-label", window.StudioI18n.t("调整{0}宽度", [names[id]]));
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
        if (event.target.checked && ["chat", "inspector"].includes(id))
          s.activeTab = id;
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
    workspaces.page = "workspace";
    workspaces.home = false;
    state = model.modeDefault(mode);
    render();
    save();
  };
  el("layoutPresets").onclick = (event) => {
    const preset = event.target.dataset.layoutPreset;
    if (!preset) return;
    workspaces.page = "workspace";
    workspaces.home = false;
    update((s) => {
      s.focused = preset === "chat";
      s.activeTab = preset === "edit" ? "inspector" : "chat";
      s.visible.chat = preset !== "edit";
      s.visible.inspector = preset === "edit";
      s.visible.library = true;
      s.visible.preview = true;
      s.visible.timeline = true;
      s.order = [...model.defaults().order];
    });
  };
  el("focusChat").onclick = () => setFocus(workspaces.page === "image" ? !imageChat.focused : !state.focused);
  el("chatInspector").onclick = () =>
    update((s) => {
      s.visible.inspector = true;
      s.activeTab = s.activeTab === "inspector" ? "chat" : "inspector";
    });
  window.addEventListener("workspace-inspector", () => {
    workspaces.page = "workspace";
    workspaces.home = false;
    update((s) => {
      s.visible.inspector = true;
      s.activeTab = "inspector";
      s.focused = false;
    });
  });
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      ((workspaces.page === "workspace" && !workspaces.home && state.focused && state.visible.chat) || (workspaces.page === "image" && imageChat.focused)) &&
      !document.querySelector("dialog[open]")
    )
      setFocus(false);
  });
  function setMode(requested) {
    if(projectKind === "image") { showImage(); return; }
    const next = model.resolveMode(requested);
    if (!model.MODES.includes(next)) return;
    workspaces.page = "workspace";
    const wasHome = workspaces.home, changed = next !== mode;
    workspaces.home = false;
    if (changed) {
      workspaces.layouts[mode] = state;
      mode = next;
      state = workspaces.layouts[mode];
    }
    if (wasHome) state.focused = false;
    render();
    save();
    // Older agents and links keep reaching the tools within the editing view.
    if (requested === "sound") window.dispatchEvent(new Event("workspace-audio-mode"));
    else if (changed || requested === "generate") window.dispatchEvent(new Event("workspace-video-mode"));
    if (requested === "generate") window.StudioCandidates.open();
  }
  function openWorkspace(next) {
    if (!model.MODES.includes(model.resolveMode(next))) return;
    setMode(next);
    if (state.focused) update(s => { s.focused = false; });
  }
  function showConversation() {
    if(projectKind === "image") {toggle(true);el("chatInput").focus();return;}
    workspaces.page = "workspace";
    workspaces.home = true;
    render(); save();
    el("chatInput").focus({ preventScroll: true });
  }
  el("returnConversation").onclick = showConversation;
  function showExtensions() {
    if(!["extensions","models","settings"].includes(workspaces.page)) auxiliaryReturn=workspaces.page;
    for (const id of ["player", "sourcePlayer"]) el(id).pause();
    workspaces.page = "extensions";
    render(); save();
    el("extensionsHeading").focus({preventScroll: true});
  }
  function showModels() {
    if(!["extensions","models","settings"].includes(workspaces.page)) auxiliaryReturn=workspaces.page;
    for (const id of ["player", "sourcePlayer"]) el(id).pause();
    workspaces.page = "models";
    render();save();
    el("modelLibraryTitle").tabIndex=-1;
    el("modelLibraryTitle").focus({preventScroll:true});
  }
  function showSettings() {
    if(!["extensions","models","settings"].includes(workspaces.page)) auxiliaryReturn=workspaces.page;
    for(const id of ["player","sourcePlayer"]) el(id).pause();
    workspaces.page='settings';render();save();
    el('settingsTitle').focus({preventScroll:true});
  }
  function returnToWorkspace() {
    workspaces.page = auxiliaryReturn === "home" ? "home" : projectKind === "image" ? "image" : "workspace";
    render(); save();
    (workspaces.home ? el("chatInput") : el("navScenes")).focus({preventScroll: true});
  }
  document.querySelectorAll("[data-open-extensions]").forEach(button => {
    button.onclick = showExtensions;
  });
  el("extensionsBack").onclick = returnToWorkspace;
  document.querySelectorAll("[data-open-workspace]").forEach(button => {
    button.onclick = () => openWorkspace(button.dataset.openWorkspace);
  });
  function setLibraryTab(tab) {
    if(projectKind === "image") { showImage(); return; }
    if (!["story", "media", "assets"].includes(tab)) return;
    workspaces.page = "workspace";
    update((s) => {
      workspaces.home = false;
      s.focused = false;
      s.libraryTab = tab;
      s.visible.library = true;
    });
  }
  el("workspaceModes").onclick = (event) => {
    const button = event.target.closest("[data-workspace]");
    if (button) setMode(button.dataset.workspace);
  };
  el("dockTabs").onclick = (event) => {
    const button = event.target.closest("[data-dock-tab]");
    if (button)
      update((s) => {
        workspaces.page = "workspace";
        s.visible[button.dataset.dockTab] = true;
        s.activeTab = button.dataset.dockTab;
        s.focused = false;
      });
  };
  el("layoutDocked").onchange = () =>
    update((s) => {
      s.docked = el("layoutDocked").checked;
    });
  // Panel drag MIME is distinct from media/reference drags.
  const PANEL_MIME = "application/x-magentic-panel";
  for (const [id, node] of Object.entries(nodes)) {
    const heading =
      node.querySelector(".panel-title") ||
      node.querySelector(".preview-heading");
    if (!heading) continue;
    heading.draggable = true;
    heading.title = window.StudioI18n.t("拖动标题交换面板位置，拖到右侧标签合并 AI 与属性");
    heading.addEventListener("dragstart", (event) => {
      if (event.target.closest("button,input,select")) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(PANEL_MIME, id);
      event.dataTransfer.effectAllowed = "move";
    });
    heading.addEventListener("dragover", (event) => {
      if ([...event.dataTransfer.types].includes(PANEL_MIME))
        event.preventDefault();
    });
    heading.addEventListener("drop", (event) => {
      const source = event.dataTransfer.getData(PANEL_MIME);
      if (!nodes[source] || source === id) return;
      event.preventDefault();
      update((s) => {
        const from = s.order.indexOf(source),
          to = s.order.indexOf(id);
        [s.order[from], s.order[to]] = [s.order[to], s.order[from]];
        if (["chat", "inspector"].includes(source) && id === "library")
          s.docked = false;
      });
    });
  }
  el("dockTabs").addEventListener("dragover", (event) => {
    if ([...event.dataTransfer.types].includes(PANEL_MIME))
      event.preventDefault();
  });
  el("dockTabs").addEventListener("drop", (event) => {
    const source = event.dataTransfer.getData(PANEL_MIME);
    if (!["chat", "inspector"].includes(source)) return;
    event.preventDefault();
    update((s) => {
      s.docked = true;
      s.activeTab = source;
      s.visible[source] = true;
    });
  });
  window.addEventListener("language-change", () => {
    render();
    syncSettings();
    for (const id of ["library", "inspector"]) handles[id].setAttribute("aria-label", window.StudioI18n.t("调整{0}宽度", [names[id]]));
  });
  window.addEventListener("resize", render);
  function showHome() {
    for(const id of ["player","sourcePlayer"]) el(id).pause();
    workspaces.page="home";workspaces.home=false;render();save();
  }
  function showImage() {
    for(const id of ["player","sourcePlayer"]) el(id).pause();
    workspaces.page="image";workspaces.home=false;render();save();
  }
  window.addEventListener("workspace-state",event=>{
    const next=event.detail.projectType || "video";
    if(next!==projectKind){projectKind=next;render();}
  });
  render();
  return {
    toggle,
    setFocus,
    setMode,
    setLibraryTab,
    getMode: () => mode,
    openWorkspace,
    showConversation,
    showExtensions,
    showModels,
    showSettings,
    showHome,
    showImage,
    returnToWorkspace,
    getPage: () => workspaces.page,
    isHome: () => workspaces.home,
    getState: () => structuredClone(state),
  };
})();
