
const BROWSER_TOOLS = {
  read_page: (tabId) => readPage(tabId),
  async navigate(tabId, { url }) {
    if (!/^https?:\/\//i.test(url ?? "")) throw new Error("only http(s) URLs can be opened");
    await browser.tabs.update(tabId, { url });
    return afterAction(tabId, `Opened ${url}`);
  },
  click: (tabId, { ref }) => inPage(tabId, clickRef, [ref]),
  type: (tabId, { ref, text, submit }) => inPage(tabId, typeRef, [ref, String(text ?? ""), Boolean(submit)]),
};

const stripQuery = (url) => String(url ?? "").split(/[?#]/)[0];

function describeTool(name, a = {}) {
  if (name === "navigate") return `open ${stripQuery(a.url)}`;
  if (name === "click") return `click [${a.ref}]`;
  if (name === "type") return `type "${String(a.text ?? "").slice(0, 40)}" into [${a.ref}]${a.submit ? " and submit" : ""}`;
  return name.replace("_", " ");
}

async function readPage(tabId) {
  const [r] = await browser.scripting.executeScript({ target: { tabId }, func: snapshot });
  const s = r.result;
  return `Title: ${s.title}\nURL: ${s.url}\n\nElements:\n${s.elements || "(none)"}\n\nText:\n${s.text}`;
}

async function inPage(tabId, func, args) {
  const [r] = await browser.scripting.executeScript({ target: { tabId }, func, args });
  if (!r.result?.ok) throw new Error(r.result?.text ?? "the page script failed");
  return afterAction(tabId, r.result.text);
}

async function afterAction(tabId, what) {
  await sleep(500);
  for (let i = 0; i < 40 && (await browser.tabs.get(tabId)).status === "loading"; i++) await sleep(250);
  return `${what}\n\n${await readPage(tabId)}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


function snapshot() {
  const SELECTOR = "a[href], button, input:not([type=hidden]), textarea, select, summary, " +
    "[role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem], [contenteditable=''], [contenteditable=true]";
  const refs = [];
  const lines = [];
  for (const el of document.querySelectorAll(SELECTOR)) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(el).visibility === "hidden") continue;
    refs.push(el);
    const tag = el.tagName.toLowerCase();
    const kind = el.getAttribute("role") || (tag === "input" ? `input:${el.type}` : tag);
    const label = el.type === "password" ? "" // never expose a password value
      : el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || "";
    let line = `[${refs.length}] ${kind} "${label.trim().replace(/\s+/g, " ").slice(0, 80)}"`;
    if (tag === "a") line += ` -> ${el.href.slice(0, 150)}`;
    lines.push(line);
    if (refs.length >= 400) break;
  }
  globalThis.spaiRefs = refs;
  return {
    title: document.title,
    url: location.href,
    elements: lines.join("\n"),
    text: (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").slice(0, 20000),
  };
}

function clickRef(ref) {
  const el = globalThis.spaiRefs?.[ref - 1];
  if (!el?.isConnected) return { ok: false, text: `Element [${ref}] is gone; call read_page again.` };
  el.scrollIntoView({ block: "center" });
  el.focus?.();
  el.click();
  return { ok: true, text: `Clicked [${ref}]` };
}

function typeRef(ref, text, submit) {
  const el = globalThis.spaiRefs?.[ref - 1];
  if (!el?.isConnected) return { ok: false, text: `Element [${ref}] is gone; call read_page again.` };
  if (el.type === "password") return { ok: false, text: "Typing into password fields is not allowed." };
  el.focus();
  if (el.isContentEditable) el.textContent = text;
  else el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  if (submit) {
    if (el.form) el.form.requestSubmit();
    else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  }
  return { ok: true, text: `Typed into [${ref}]${submit ? " and submitted" : ""}` };
}
