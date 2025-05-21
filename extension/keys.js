
const PAGE_SHORTCUTS = { KeyK: "open-thread", KeyE: "toggle-sidebar" };
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

addEventListener("keydown", (e) => {
  const command = PAGE_SHORTCUTS[e.code];
  if (!command || !e.isTrusted || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const el = e.composedPath()[0];
  const textField = el.isContentEditable || el.tagName === "TEXTAREA" ||
    (el.tagName === "INPUT" && !NON_TEXT_INPUTS.has(el.type));
  if (!textField) return; // elsewhere the manifest shortcut works
  e.preventDefault(); // also keeps the character out of the field
  e.stopImmediatePropagation();
  if (e.key === "Dead") el.blur();
  browser.runtime.sendMessage({ command });
}, true);
