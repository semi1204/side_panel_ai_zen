
browser.commands.onCommand.addListener((command, tab) => runShortcut(command, tab));
browser.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id === browser.runtime.id && sender.tab) runShortcut(msg.command, sender.tab);
});

async function runShortcut(command, tab) {
  if (command === "toggle-sidebar") {
    if (await browser.sidebarFocus.toggle(tab.windowId)) setPending(tab, { kind: "thread", quote: null });
    return;
  }
  await browser.sidebarFocus.open(tab.windowId);
  if (command === "pick-model") return setPending(tab, { kind: "picker" });
  const sel = await browser.scripting
    .executeScript({ target: { tabId: tab.id }, func: grabSelection })
    .then(([r]) => r?.result, () => null); // restricted pages (about:, PDF viewer) reject
  return setPending(tab, { kind: "thread", quote: sel?.text ? sel : null });
}

function setPending(tab, p) {
  return browser.storage.session.set({ pending: { ...p, windowId: tab.windowId, ts: Date.now() } });
}

function grabSelection() {
  const el = document.activeElement;
  let text = "";
  if (el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && el.type !== "password"))
      && typeof el.selectionStart === "number") {
    text = el.value.slice(el.selectionStart, el.selectionEnd);
  }
  if (!text) text = String(window.getSelection() ?? "");
  return { text: text.trim().slice(0, 20000), title: document.title, url: location.href.split(/[?#]/)[0] };
}
