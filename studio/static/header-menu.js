"use strict";

/** Secondary workspace actions; business handlers remain in their own modules. */
(() => {
  const menu = document.getElementById("headerMore");
  const trigger = menu.querySelector("summary");
  function close(restoreFocus = false) {
    menu.open = false;
    if (restoreFocus) trigger.focus();
  }
  menu.addEventListener("click", (event) => {
    // Let the action open its dialog without leaving the popup behind it.
    if (event.target.closest(".header-menu button") && !event.target.closest(".studio-select")) close();
  });
  document.addEventListener("pointerdown", (event) => {
    if (menu.open && !menu.contains(event.target)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.open) {
      event.preventDefault();
      close(true);
    }
  });
  menu.addEventListener("focusout", (event) => {
    // activeElement can temporarily be body between pointerdown and click.
    // relatedTarget identifies an actual focus transfer without hiding the
    // menu before its button receives the click.
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) close();
  });
})();
