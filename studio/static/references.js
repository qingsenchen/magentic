"use strict";

/**
 * Element-reference transport and composer UI.
 *
 * Workspace adapters register types; this module owns drafts and drag/drop.
 * The server resolves {kind, id} again before accepting a chat message.
 */
window.StudioReferences = (() => {
  const MIME_TYPE = "application/x-magentic-reference";
  const MAX_REFERENCES = 12;
  const types = new Map();
  const escape = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );

  function registerType(kind, adapter) {
    if (types.has(kind)) throw Error(`Duplicate reference type: ${kind}`);
    if (
      !adapter.label ||
      typeof adapter.locate !== "function" ||
      typeof adapter.resolve !== "function"
    ) {
      throw Error("Reference adapters require label, locate and resolve");
    }
    types.set(kind, adapter);
    return () => types.delete(kind);
  }

  function markup(reference, { removable = false, locked = false } = {}) {
    const label = types.get(reference.kind)?.label || window.StudioI18n.t("元素");
    const remove = removable
      ? `<button type="button"
      data-remove-reference="${escape(reference.kind + ":" + reference.id)}"
      aria-label="${window.StudioI18n.html("移除引用 {0}", [escape(reference.title)])}" ${locked ? "disabled" : ""}>×</button>`
      : "";
    return `<span class="chat-reference" title="${escape(label)} · ${escape(reference.title)}">
      <span class="reference-type">${escape(label)}</span>
      <span class="reference-title">${escape(reference.title)}</span>${remove}</span>`;
  }

  function mount({
    getWorkspace,
    openChat,
    reportError,
    setDragging = () => {},
  }) {
    const panel = document.getElementById("aiPanel");
    const chips = document.getElementById("chatReferences");
    const hint = document.getElementById("chatDropHint");
    const input = document.getElementById("chatInput");
    const toggleButton = document.getElementById("toggleChat");
    const drafts = new Map();
    let projectId = null;
    let locked = false;
    let dragDepth = 0;
    let openTimer = null;
    let pointerReference = null, suppressReferenceClick = 0;
    const listeners = [];
    const current = () => drafts.get(projectId) || [];

    // Keep listener disposal explicit for future workspace remounts.
    function listen(node, event, handler, options) {
      node.addEventListener(event, handler, options);
      listeners.push(() => node.removeEventListener(event, handler, options));
    }

    function render() {
      const references = current();
      chips.innerHTML = references
        .map((ref) => markup(ref, { removable: true, locked }))
        .join("");
      hint.textContent = references.length
        ? window.StudioI18n.t("已引用 {0}/{1} 个元素 · 描述你希望如何修改", [references.length, MAX_REFERENCES])
        : window.StudioI18n.t(getWorkspace().project?.project_type === "image" ? "拖入图层、素材或画布" : "拖入分镜、原声或对白，指定 AI 操作对象");
    }

    listen(window, "language-change", render);

    function resolve(kind, id) {
      const workspace = getWorkspace();
      const item = types.get(kind)?.resolve(id, workspace);
      return item
        ? { kind, id, title: item.title, project_id: workspace.projectId }
        : null;
    }

    function locate(node) {
      const workspace = getWorkspace();
      for (const [kind, adapter] of types) {
        const id = adapter.locate(node, workspace);
        if (id) return resolve(kind, id);
      }
      return null;
    }

    function add(value) {
      if (locked) throw Error(window.StudioI18n.t("请等待 AI 完成本轮处理后添加引用"));
      if (!value || value.project_id !== projectId)
        throw Error(window.StudioI18n.t("只能引用当前项目中的元素"));
      const reference = resolve(value.kind, value.id);
      if (!reference) throw Error(window.StudioI18n.t("元素已删除，请重新选择"));
      const references = current();
      if (
        references.some(
          (ref) => ref.kind === reference.kind && ref.id === reference.id,
        )
      )
        return;
      if (references.length >= MAX_REFERENCES)
        throw Error(window.StudioI18n.t("每条消息最多引用 {0} 个元素", [MAX_REFERENCES]));
      drafts.set(projectId, [...references, reference]);
      render();
      window.dispatchEvent(new CustomEvent("chat-references-changed",{detail:{projectId,references:current()}}));
      openChat();
      input.focus();
    }

    function clearDrag() {
      dragDepth = 0;
      setDragging(false);
      clearTimeout(openTimer);
      panel.classList.remove("reference-drop-over", "reference-drag-active");
    }

    // Reference handles use pointer capture so WebViews do not depend on the
    // operating system's HTML drag transport. Row dragging still reorders layers.
    listen(document,"pointerdown",event=>{
      const node=event.target.closest("[data-reference-action]");
      if(!node||event.button!==0||locked)return;
      const reference=locate(node);if(!reference)return;
      event.preventDefault();
      pointerReference={node,reference,id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};
      node.setPointerCapture(event.pointerId);
    });
    listen(document,"pointermove",event=>{
      const drag=pointerReference;if(!drag||event.pointerId!==drag.id)return;
      if(!drag.moved&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
      drag.moved=true;setDragging(true);panel.classList.add("reference-drag-active");
      const target=document.elementFromPoint(event.clientX,event.clientY);
      if(toggleButton.contains(target)&&panel.hidden)openChat();
      panel.classList.toggle("reference-drop-over",panel.contains(target));
    });
    function finishPointer(event,cancelled=false){
      const drag=pointerReference;if(!drag||event.pointerId!==drag.id)return;
      pointerReference=null;suppressReferenceClick=Date.now()+400;
      const target=document.elementFromPoint(event.clientX,event.clientY);
      clearDrag();
      if(drag.node.hasPointerCapture(drag.id))drag.node.releasePointerCapture(drag.id);
      if(!cancelled&&(!drag.moved||panel.contains(target)||toggleButton.contains(target))){
        try{add(drag.reference);}catch(error){reportError(error.message);}
      }
    }
    listen(document,"pointerup",event=>finishPointer(event));
    listen(document,"pointercancel",event=>finishPointer(event,true));
    listen(document,"lostpointercapture",event=>finishPointer(event,true));

    const accepts = (event) =>
      Array.from(event.dataTransfer?.types || []).includes(MIME_TYPE);
    function drop(event) {
      if (!accepts(event)) return;
      event.preventDefault();
      event.stopPropagation();
      clearDrag();
      try {
        add(JSON.parse(event.dataTransfer.getData(MIME_TYPE)));
      } catch (error) {
        reportError(error.message);
      }
    }

    // Add the custom payload without changing the timeline's reorder handlers.
    listen(
      document,
      "dragstart",
      (event) => {
        const reference = locate(event.target);
        if (!reference) return;
        if (locked) return event.preventDefault();
        event.dataTransfer.setData(MIME_TYPE, JSON.stringify(reference));
        event.dataTransfer.setData(
          "text/plain",
          `${types.get(reference.kind).label}：${reference.title}`,
        );
        event.dataTransfer.effectAllowed = "copyMove";
        setDragging(true);
        panel.classList.add("reference-drag-active");
      },
      true,
    );
    listen(document, "dragend", clearDrag);
    listen(panel, "dragenter", (event) => {
      if (!accepts(event)) return;
      event.preventDefault();
      dragDepth++;
      panel.classList.add("reference-drop-over");
    });
    listen(panel, "dragover", (event) => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = locked ? "none" : "copy";
    });
    listen(panel, "dragleave", (event) => {
      if (!accepts(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) panel.classList.remove("reference-drop-over");
    });
    listen(panel, "drop", drop);
    listen(toggleButton, "dragenter", (event) => {
      if (!accepts(event) || !panel.hidden) return;
      clearTimeout(openTimer);
      openTimer = setTimeout(openChat, 350);
    });
    listen(toggleButton, "dragover", (event) => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    });
    listen(toggleButton, "dragleave", () => clearTimeout(openTimer));
    listen(toggleButton, "drop", drop);
    listen(chips, "click", (event) => {
      const button = event.target.closest("[data-remove-reference]");
      if (!button || locked) return;
      drafts.set(
        projectId,
        current().filter(
          (ref) => ref.kind + ":" + ref.id !== button.dataset.removeReference,
        ),
      );
      render();
      window.dispatchEvent(new CustomEvent("chat-references-changed",{detail:{projectId,references:current()}}));
    });
    listen(document, "click", (event) => {
      const source = event.target.closest("[data-reference-action]");
      if (!source) return;
      if(Date.now()<suppressReferenceClick)return;
      try {
        add(locate(source));
      } catch (error) {
        reportError(error.message);
      }
    });
    listen(document, "keydown", (event) => {
      if (
        event.target.matches('[data-reference-action][role="button"]') &&
        ["Enter", " "].includes(event.key)
      ) {
        event.preventDefault();
        event.target.click();
      }
    });

    return {
      add,
      setProject(id) {
        projectId = id;
        render();
      },
      setLocked(value) {
        if (locked === value) return;
        locked = value;
        render();
      },
      payload() {
        return current().map(({ kind, id }) => ({ kind, id }));
      },
      clear(id) {
        drafts.delete(id);
        render();
      },
      dispose() {
        clearDrag();
        listeners.reverse().forEach((remove) => remove());
      },
    };
  }

  return { registerType, mount, markup };
})();
