"use strict";

/** Layout preferences and resizing, independent of chat requests and editor state. */
window.StudioChatLayout = (() => {
  const workspace = document.querySelector(".workspace");
  const panel = document.getElementById("aiPanel");
  const handle = document.getElementById("chatResizer");
  const focusButton = document.getElementById("focusChat");
  const inspectorButton = document.getElementById("chatInspector");
  let requestedWidth =
    Number(localStorage.getItem("shapemove-chat-width")) || 460;
  let focused = localStorage.getItem("shapemove-chat-focus") === "1";
  let showInspector = false;
  let drag = null;

  function bounds() {
    return {
      min: 360,
      max: Math.max(
        360,
        Math.min(800, innerWidth - (innerWidth > 1200 ? 580 : 360)),
      ),
    };
  }

  function applyWidth() {
    const { min, max } = bounds();
    const width = Math.round(Math.min(max, Math.max(min, requestedWidth)));
    workspace.style.setProperty("--chat-width", `${width}px`);
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(width));
    return width;
  }

  function render() {
    const open = !panel.hidden;
    workspace.classList.toggle("chat-hidden", !open);
    workspace.classList.toggle("chat-focused", open && focused);
    workspace.classList.toggle(
      "chat-with-inspector",
      open && showInspector && !focused,
    );
    document
      .getElementById("toggleChat")
      .setAttribute("aria-expanded", String(open));
    focusButton.textContent = focused ? "返回剪辑 ↙" : "展开对话 ↗";
    focusButton.setAttribute("aria-pressed", String(focused));
    focusButton.title = focused
      ? "返回视频与时间线，Esc 也可返回"
      : "展开为专注对话工作区";
    inspectorButton.setAttribute("aria-pressed", String(showInspector));
    inspectorButton.hidden = focused;
    handle.hidden = focused || !open;
    applyWidth();
  }

  function toggle(open) {
    panel.hidden = !open;
    localStorage.setItem("shapemove-chat-open", open ? "1" : "0");
    render();
  }

  function setFocus(value) {
    focused = value;
    localStorage.setItem("shapemove-chat-focus", value ? "1" : "0");
    toggle(true);
    document.getElementById("chatInput").focus({ preventScroll: true });
  }

  function finishResize() {
    if (!drag) return;
    drag = null;
    document.body.classList.remove("resizing-chat");
    localStorage.setItem("shapemove-chat-width", String(requestedWidth));
  }

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || innerWidth <= 760) return;
    drag = { x: event.clientX, width: applyWidth() };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("resizing-chat");
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const { min, max } = bounds();
    requestedWidth = Math.min(
      max,
      Math.max(min, drag.width + drag.x - event.clientX),
    );
    applyWidth();
  });
  handle.addEventListener("pointerup", finishResize);
  handle.addEventListener("pointercancel", finishResize);
  handle.addEventListener("lostpointercapture", finishResize);
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const { min, max } = bounds();
    requestedWidth =
      event.key === "Home"
        ? min
        : event.key === "End"
          ? max
          : Math.min(
              max,
              Math.max(
                min,
                applyWidth() + (event.key === "ArrowLeft" ? 24 : -24),
              ),
            );
    applyWidth();
    localStorage.setItem("shapemove-chat-width", String(requestedWidth));
  });
  handle.addEventListener("dblclick", () => {
    requestedWidth = 460;
    localStorage.removeItem("shapemove-chat-width");
    applyWidth();
  });
  focusButton.onclick = () => setFocus(!focused);
  inspectorButton.onclick = () => {
    showInspector = !showInspector;
    render();
  };
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      focused &&
      !panel.hidden &&
      !document.querySelector("dialog[open]")
    )
      setFocus(false);
  });
  function revealInspector() {
    showInspector = true;
    focused = false;
    localStorage.setItem("shapemove-chat-focus", "0");
    render();
  }
  window.addEventListener("workspace-inspector", revealInspector);
  window.addEventListener("resize", applyWidth);
  toggle(localStorage.getItem("shapemove-chat-open") !== "0");
  return { toggle, setFocus };
})();
