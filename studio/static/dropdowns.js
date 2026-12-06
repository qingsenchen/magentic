"use strict";

/** Shared listbox UI. Hidden selects retain form values and existing handlers. */
window.StudioDropdowns = (() => {
  const controls = new Map();
  let opened = null, sequence = 0;
  const selectPrototype = HTMLSelectElement.prototype;

  function enhance(select) {
    if (controls.has(select) || select.hidden || select.multiple || select.size > 1) return;
    const identity = select.id || `studio-select-${++sequence}`;
    const labels = [...select.labels];
    const wrapper = document.createElement("span");
    wrapper.className = "studio-select";
    wrapper.dataset.selectId = select.id || "";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "studio-select-trigger";
    button.id = `${identity}Toggle`;
    button.setAttribute("role", "combobox");
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-autocomplete", "none");
    const value = document.createElement("span");
    value.className = "studio-select-value";
    value.id = `${identity}Value`;
    const arrow = document.createElement("span");
    arrow.className = "studio-select-arrow";
    arrow.setAttribute("aria-hidden", "true");
    button.append(value, arrow);
    const menu = document.createElement("div");
    menu.className = "studio-select-menu";
    menu.id = `${identity}Menu`;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("popover", "manual");
    menu.hidden = true;
    button.setAttribute("aria-controls", menu.id);
    select.before(wrapper);
    wrapper.append(select, button, menu);
    select.classList.add("studio-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    const labelIds = labels.map((label, index) => {
      if (!label.id) label.id = `${identity}Label${index}`;
      // A label that wraps this control must not include the current value twice.
      if (label.htmlFor === select.id && select.id) label.htmlFor = button.id;
      return label;
    });
    let active = -1, options = [], optionSignature = "", search = "", searchTime = 0;

    function icon(name) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.classList.add("provider-icon");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(svg.namespaceURI, "use");
      use.setAttribute("href", `/provider-icons.svg#${name}`);
      svg.append(use);
      return svg;
    }
    const unavailable = option => option.disabled || option.parentElement?.disabled;
    const enabled = () => options.map((option, i) => !unavailable(option) && !option.hidden ? i : -1).filter(i => i >= 0);
    function highlight(index, scroll = true) {
      active = index;
      for (const row of menu.querySelectorAll("[role=option]")) row.classList.toggle("active", Number(row.dataset.index) === index);
      const row = menu.querySelector(`[data-index="${index}"]`);
      if (row) {
        button.setAttribute("aria-activedescendant", row.id);
        if (scroll) row.scrollIntoView({block: "nearest"});
      } else button.removeAttribute("aria-activedescendant");
    }
    function position() {
      if (opened !== control) return;
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height || select.closest("dialog:not([open])")) { close(); return; }
      const margin = 8, gap = 5;
      const width = Math.min(Math.max(rect.width, 180), innerWidth - margin * 2);
      const below = innerHeight - rect.bottom - margin - gap;
      const above = rect.top - margin - gap;
      const upwards = below < Math.min(menu.scrollHeight + 2, 240) && above > below;
      const height = Math.max(0, Math.min(300, upwards ? above : below));
      menu.style.width = `${width}px`;
      menu.style.maxHeight = `${height}px`;
      menu.style.left = `${Math.max(margin, Math.min(rect.left, innerWidth - width - margin))}px`;
      menu.style.top = `${upwards ? rect.top - gap - Math.min(menu.scrollHeight + 2, height) : rect.bottom + gap}px`;
    }
    function refresh() {
      if (!select.isConnected) { close(); controls.delete(select); return; }
      wrapper.hidden = select.hidden;
      button.disabled = select.matches(":disabled");
      button.title = select.title || "";
      button.setAttribute("aria-required", String(select.required));
      const explicit = select.getAttribute("aria-label");
      const labelledBy = select.getAttribute("aria-labelledby");
      const external = labelIds.filter(label => !label.contains(wrapper)).map(label => label.id);
      const wrapping = labelIds.filter(label => label.contains(wrapper)).map(label => [...label.childNodes].filter(node => node !== wrapper).map(node => node.textContent).join(" ").trim()).join(" ");
      if (labelledBy || external.length) {
        button.setAttribute("aria-labelledby", `${labelledBy || external.join(" ")} ${value.id}`);
        button.removeAttribute("aria-label");
      } else {
        button.removeAttribute("aria-labelledby");
        if (explicit || wrapping) button.setAttribute("aria-label", explicit || wrapping);
      }
      menu.setAttribute("aria-label", explicit || labelIds.map(label => [...label.childNodes].filter(node => node !== wrapper).map(node => node.textContent).join(" ").trim()).join(" ") || value.textContent);
      const selected = select.options[select.selectedIndex];
      const text = selected?.label || "—";
      if (value.dataset.value !== text || value.dataset.icon !== (selected?.dataset.icon || "")) {
        value.replaceChildren();
        if (selected?.dataset.icon) value.append(icon(selected.dataset.icon));
        const caption = document.createElement("span");
        caption.textContent = text;
        value.append(caption);
        value.dataset.value = text;
        value.dataset.icon = selected?.dataset.icon || "";
      }
      const next = JSON.stringify([...select.options].map(option => [option.value, option.label, unavailable(option), option.hidden, option.selected, option.parentElement?.label, option.dataset.icon]));
      if (next !== optionSignature) {
        optionSignature = next;
        options = [...select.options];
        menu.replaceChildren();
        let group = null;
        options.forEach((option, index) => {
          if (option.hidden) return;
          if (option.parentElement?.tagName === "OPTGROUP" && option.parentElement !== group) {
            group = option.parentElement;
            const heading = document.createElement("div");
            heading.className = "studio-select-group";
            heading.textContent = group.label;
            heading.setAttribute("role", "presentation");
            menu.append(heading);
          }
          const row = document.createElement("div");
          row.id = `${identity}Option${index}`;
          row.dataset.index = String(index);
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", String(option.selected));
          row.setAttribute("aria-disabled", String(!!unavailable(option)));
          if (option.dataset.icon) row.append(icon(option.dataset.icon));
          const caption = document.createElement("span");
          caption.textContent = option.label;
          row.append(caption);
          const check = document.createElement("span");
          check.className = "studio-select-check";
          check.setAttribute("aria-hidden", "true");
          check.textContent = option.selected ? "✓" : "";
          row.append(check);
          menu.append(row);
        });
        if (opened === control) {
          if (!enabled().includes(active)) active = enabled()[0] ?? -1;
          highlight(active, false);
          position();
        }
      }
      if (button.disabled || select.hidden) close();
    }
    function close(focus = false) {
      if (opened !== control) return;
      if (menu.hidePopover && menu.matches(":popover-open")) menu.hidePopover();
      menu.hidden = true;
      opened = null;
      button.setAttribute("aria-expanded", "false");
      button.removeAttribute("aria-activedescendant");
      search = "";
      if (focus && button.isConnected) button.focus({preventScroll: true});
    }
    function open(direction = 1) {
      refresh();
      if (button.disabled || !enabled().length) return;
      if (opened === control) return;
      opened?.close();
      // WebKit does not focus a button on pointer click by default.
      button.focus({preventScroll: true});
      opened = control;
      menu.hidden = false;
      if (menu.showPopover) menu.showPopover();
      button.setAttribute("aria-expanded", "true");
      position();
      const choices = enabled();
      highlight(choices.includes(select.selectedIndex) ? select.selectedIndex : (direction < 0 ? choices.at(-1) : choices[0]));
    }
    function choose(index) {
      if (button.disabled || !options[index] || unavailable(options[index])) return;
      const changed = select.selectedIndex !== index;
      select.selectedIndex = index;
      close(true);
      if (changed) {
        select.dispatchEvent(new Event("input", {bubbles: true}));
        select.dispatchEvent(new Event("change", {bubbles: true}));
      }
      refresh();
    }
    const control = {refresh, close, position, wrapper, button};
    controls.set(select, control);
    // Existing renderers assign .value without a DOM mutation or change event.
    for (const property of ["value", "selectedIndex"]) {
      const descriptor = Object.getOwnPropertyDescriptor(selectPrototype, property);
      Object.defineProperty(select, property, {
        configurable: true,
        get() { return descriptor.get.call(this); },
        set(next) { descriptor.set.call(this, next); refresh(); },
      });
    }
    button.addEventListener("click", () => opened === control ? close() : open());
    button.addEventListener("keydown", event => {
      if (event.isComposing || event.ctrlKey || event.metaKey) return;
      const choices = enabled();
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        if (opened !== control) {
          open(event.key === "ArrowUp" ? -1 : 1);
          if (event.key === "Home") highlight(choices[0]);
          if (event.key === "End") highlight(choices.at(-1));
          return;
        }
        const at = choices.indexOf(active);
        highlight(event.key === "Home" ? choices[0] : event.key === "End" ? choices.at(-1) : choices[Math.max(0, Math.min(choices.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]);
      } else if (["Enter", " "].includes(event.key)) {
        event.preventDefault();
        if (opened === control) choose(active); else open();
      } else if (event.key === "Escape" && opened === control) {
        event.preventDefault(); event.stopPropagation(); close();
      } else if (event.key === "Tab") close();
      else if (event.key.length === 1 && !event.altKey) {
        event.preventDefault(); open();
        const now = Date.now();
        search = now - searchTime > 700 ? event.key : search + event.key;
        searchTime = now;
        const query = search.toLocaleLowerCase();
        const found = choices.find(index => options[index].label.toLocaleLowerCase().startsWith(query));
        if (found !== undefined) highlight(found);
      }
    });
    menu.addEventListener("pointerdown", event => event.preventDefault());
    menu.addEventListener("pointermove", event => {
      const row = event.target.closest("[role=option]");
      if (row && row.getAttribute("aria-disabled") !== "true") highlight(Number(row.dataset.index), false);
    });
    menu.addEventListener("click", event => {
      // Options inside a wrapping <label> must not activate the trigger again.
      event.preventDefault();
      event.stopPropagation();
      const row = event.target.closest("[role=option]");
      if (row) choose(Number(row.dataset.index));
    });
    button.addEventListener("blur", () => close());
    select.addEventListener("change", refresh);
    select.addEventListener("invalid", event => { event.preventDefault(); button.focus(); button.setAttribute("aria-invalid", "true"); });
    select.addEventListener("input", () => button.removeAttribute("aria-invalid"));
    refresh();
  }
  function enhanceSuggestions(input) {
    if (controls.has(input)) return;
    const listId = input.getAttribute("list");
    if (!listId) return;
    input.dataset.studioList = listId;
    input.removeAttribute("list");
    input.autocomplete = "off";
    const wrapper = document.createElement("span");
    wrapper.className = "studio-select studio-suggestions";
    input.before(wrapper);
    const menu = document.createElement("div");
    menu.id = `studio-suggestions-${++sequence}`;
    menu.className = "studio-select-menu";
    menu.hidden = true;
    menu.setAttribute("popover", "manual");
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", input.placeholder);
    wrapper.append(input, menu);
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", menu.id);
    let matches = [], active = -1, committing = false;
    function close() {
      if (opened !== control) return;
      if (menu.hidePopover && menu.matches(":popover-open")) menu.hidePopover();
      menu.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      opened = null;
    }
    function position() {
      if (opened !== control) return;
      const rect = input.getBoundingClientRect();
      if (!rect.width || !rect.height || input.closest("dialog:not([open])")) { close(); return; }
      const width = Math.min(Math.max(rect.width, 180), innerWidth - 16);
      const below = innerHeight - rect.bottom - 13, above = rect.top - 13;
      const upwards = below < Math.min(menu.scrollHeight + 2, 240) && above > below;
      const height = Math.max(0, Math.min(300, upwards ? above : below));
      menu.style.width = `${width}px`;
      menu.style.maxHeight = `${height}px`;
      menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
      menu.style.top = `${upwards ? rect.top - 5 - Math.min(menu.scrollHeight + 2, height) : rect.bottom + 5}px`;
    }
    function highlight(index) {
      active = index;
      [...menu.children].forEach((row, i) => row.classList.toggle("active", i === index));
      const row = menu.children[index];
      if (row) { input.setAttribute("aria-activedescendant", row.id); row.scrollIntoView({block: "nearest"}); }
    }
    function refresh(show = false) {
      if (!input.isConnected) { close(); controls.delete(input); return; }
      if (input.matches(":disabled")) { close(); return; }
      if (committing || document.activeElement !== input || (!show && opened !== control)) return;
      const query = input.value.toLocaleLowerCase();
      matches = [...(document.getElementById(listId)?.options || [])].filter(option => !option.disabled && `${option.value} ${option.label}`.toLocaleLowerCase().includes(query)).slice(0, 100);
      if (!matches.length) { close(); return; }
      opened?.close();
      opened = control;
      menu.replaceChildren(...matches.map((option, index) => {
        const row = document.createElement("div");
        row.id = `${menu.id}-${index}`;
        row.dataset.index = String(index);
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(option.value === input.value));
        row.textContent = option.label === option.value ? option.value : `${option.value} · ${option.label}`;
        return row;
      }));
      menu.hidden = false;
      if (menu.showPopover) menu.showPopover();
      input.setAttribute("aria-expanded", "true");
      position();
      highlight(-1);
    }
    function choose(index) {
      if (!matches[index] || input.matches(":disabled")) return;
      input.value = matches[index].value;
      committing = true;
      close();
      input.dispatchEvent(new Event("input", {bubbles: true}));
      input.dispatchEvent(new Event("change", {bubbles: true}));
      committing = false;
      input.focus();
    }
    const control = {refresh, close, position, wrapper, button: input};
    controls.set(input, control);
    input.addEventListener("input", () => refresh(true));
    input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        if (opened !== control) refresh(true);
        if (opened === control) highlight(Math.max(0, Math.min(matches.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
      } else if (event.key === "Enter" && opened === control && active >= 0) {
        event.preventDefault(); choose(active);
      } else if (event.key === "Tab") close();
    });
    input.addEventListener("blur", close);
    menu.addEventListener("pointerdown", event => event.preventDefault());
    menu.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      const row = event.target.closest("[role=option]");
      if (row) choose(Number(row.dataset.index));
    });
  }
  function scan(root) {
    if (root.nodeType !== Node.ELEMENT_NODE && root !== document) return;
    if (root.matches?.("select")) enhance(root);
    root.querySelectorAll("select").forEach(enhance);
    if (root.matches?.("input[list]")) enhanceSuggestions(root);
    root.querySelectorAll("input[list]").forEach(enhanceSuggestions);
  }
  scan(document);
  new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      const select = record.target.closest?.("select");
      if (select) { enhance(select); changed.add(select); }
      if (record.target.matches?.("input[data-studio-list]")) changed.add(record.target);
      if (record.target.closest?.("datalist")) controls.forEach((control, node) => { if (node.dataset.studioList) changed.add(node); });
      if (record.target.matches?.("fieldset")) record.target.querySelectorAll("select,input[data-studio-list]").forEach(node => changed.add(node));
      for (const node of record.addedNodes) scan(node);
    }
    for (const [select, control] of controls) {
      if (!select.isConnected || changed.has(select)) control.refresh();
    }
  }).observe(document.body, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["disabled", "hidden", "selected", "label", "value", "aria-label", "title", "required"]});
  document.addEventListener("pointerdown", event => {
    if (opened && !opened.wrapper.contains(event.target)) opened.close();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && opened) {
      event.preventDefault(); event.stopPropagation(); opened.close(true);
    }
  }, true);
  document.addEventListener("scroll", () => opened?.position(), true);
  window.addEventListener("resize", () => opened?.position());
  document.addEventListener("close", () => opened?.close(), true);
  document.addEventListener("reset", () => queueMicrotask(() => controls.forEach(control => control.refresh())));
  window.addEventListener("language-change", () => controls.forEach(control => control.refresh()));
  return {refresh: () => { scan(document); controls.forEach(control => control.refresh()); }};
})();
