
const MODELS = [
  "claude-3-5-sonnet-20241022", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022", "claude-3-haiku-20240307",
  "gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini",
];
const HOST = "side_panel_ai_zen";
const SKILLS = { browse: "operate this tab: read, click, type, open pages" };
const SKILL_PREFIX = new RegExp(`^/(${Object.keys(SKILLS).join("|")})\\b\\s*`);
const store = browser.storage.local;

const $ = (sel) => document.querySelector(sel);
const log = $("#log");
const input = $("#input");
const sendBtn = $("#send");
const modelBtn = $("#model-btn");
const quoteBox = $("#quote");
const threadsBox = $("#threads");
const picker = $("#picker");
const pickerFilter = $("#picker-filter");
const pickerList = $("#picker-list");
const skillsBox = $("#skills");

let model = MODELS[0];
let thread;          // {id, title, updatedAt, messages: [{role, content, quote?, model?, sources?, error?}]}
let quote = null;    // {text, title, url} attached to the next message
let port = null;
let active = null;   // reply being streamed: {id, thread, msg, el, tabId}
let myWindow;
let lastPendingTs = 0;
const deletedIds = new Set(); // a reply still streaming must not save a deleted thread back


function newThread() {
  return { id: crypto.randomUUID(), title: "", updatedAt: Date.now(), messages: [] };
}

function saveThread(t) {
  if (deletedIds.has(t.id)) return;
  t.updatedAt = Date.now();
  return store.set({ ["thread:" + t.id]: t, ...(t === thread && { currentThread: t.id }) });
}

function openThread(t) {
  stop();
  thread = t;
  setQuote(null);
  render();
}

async function showThreads() {
  closeOverlays();
  const all = Object.entries(await store.get(null))
    .filter(([k]) => k.startsWith("thread:"))
    .map(([, t]) => t)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const items = all.map((t) => {
    const li = document.createElement("li");
    const title = Object.assign(document.createElement("span"), { textContent: t.title || "(untitled)" });
    li.title = title.textContent;
    li.append(title, confirmButton("×", "Delete?", () => deleteThreads([t.id])));
    li.classList.toggle("current", t.id === thread.id);
    li.onclick = () => {
      closeOverlays();
      if (t.id !== thread.id) {
        openThread(t);
        store.set({ currentThread: t.id });
      }
      input.focus();
    };
    return li;
  });
  if (!items.length) {
    items.push(Object.assign(document.createElement("li"), { className: "empty", textContent: "No threads yet" }));
  } else {
    const li = Object.assign(document.createElement("li"), { className: "delete-all" });
    li.append(confirmButton("Delete all threads", "Delete all? Click again", () => deleteThreads(all.map((t) => t.id))));
    items.push(li);
  }
  $("#threads-list").replaceChildren(...items);
  threadsBox.hidden = false;
}

function confirmButton(label, armedLabel, run) {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, title: label === "×" ? "Delete thread" : "" });
  b.onclick = (e) => {
    e.stopPropagation(); // don't open the thread
    if (b.classList.contains("armed")) return run();
    b.classList.add("armed");
    b.textContent = armedLabel;
  };
  return b;
}

async function deleteThreads(ids) {
  ids.forEach((id) => deletedIds.add(id));
  await store.remove(ids.map((id) => "thread:" + id));
  if (ids.includes(thread.id)) {
    openThread(newThread()); // also stops a reply still streaming into it
    await store.remove("currentThread");
  }
  showThreads();
}


function render() {
  log.replaceChildren(...thread.messages.map((m) => {
    const el = document.createElement("div");
    el.className = "msg " + m.role;
    if (m.role === "user") fillUser(el, m);
    else fillAssistant(el, m);
    return el;
  }));
  log.scrollTop = log.scrollHeight;
}

function fillUser(el, m) {
  if (m.page) {
    const p = document.createElement("div");
    p.className = "page";
    p.textContent = "📄 " + (m.page.title || m.page.url);
    p.title = m.page.url;
    el.append(p);
  }
  if (m.quote) {
    const q = document.createElement("blockquote");
    q.textContent = m.quote.text;
    q.title = `${m.quote.title}\n${m.quote.url}`;
    el.append(q);
  }
  const text = document.createElement("div");
  text.className = "text";
  text.textContent = m.content;
  el.append(text);
}

function fillAssistant(el, m) {
  el.replaceChildren(...(m.sources ?? []).map(sourcesEl));
  const body = document.createElement("div");
  body.className = "md";
  body.innerHTML = DOMPurify.sanitize(marked.parse(m.content, { gfm: true, breaks: true }));
  el.append(body);
  if (m.error) {
    const err = document.createElement("div");
    err.className = "error";
    err.textContent = m.error;
    el.append(err);
  }
}

function sourcesEl(s) {
  if (s.action) {
    const step = document.createElement("div");
    step.className = "step";
    step.textContent = `▸ ${s.action}${s.error ? ` (failed: ${s.error})` : ""}`;
    return step;
  }
  const d = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = s.error ? `Search failed: ${s.query} (${s.error})`
    : s.results ? `Searched: ${s.query} (${s.results.length})`
    : `Searching: ${s.query}…`;
  const ul = document.createElement("ul");
  for (const r of s.results ?? []) {
    const a = document.createElement("a");
    a.href = r.url;
    a.textContent = r.title || r.url;
    const li = document.createElement("li");
    li.append(a);
    ul.append(li);
  }
  d.append(summary, ul);
  return d;
}

let frame = 0;
function scheduleRender() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!active || active.thread !== thread) return;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    fillAssistant(active.el, active.msg);
    if (atBottom) log.scrollTop = log.scrollHeight;
  });
}


async function send() {
  const text = input.value.trim();
  if (!text || active) return;
  input.value = ""; // also stops a second Enter while the page is read
  skillsBox.hidden = true;
  const skill = text.match(SKILL_PREFIX)?.[1];
  const [tab] = await browser.tabs.query({ active: true, windowId: myWindow });
  const page = await currentPage(tab.id);
  const t = thread;
  if (!t.messages.length) t.title = text.slice(0, 80);
  const reply = { role: "assistant", content: "", model, sources: [] };
  t.messages.push({ role: "user", content: text, quote, page: page && { title: page.title, url: stripQuery(page.url) } }, reply);
  setQuote(null);
  render();
  active = { id: crypto.randomUUID(), thread: t, msg: reply, el: log.lastElementChild, tabId: tab.id };
  active.el.classList.add("streaming");
  sendBtn.textContent = "Stop";
  saveThread(t);
  const history = t.messages.filter((m) => m.content);
  const messages = history.map((m, i) => toWire(m, i === history.length - 1 ? page : null));
  try {
    connect().postMessage({ type: "chat", id: active.id, model, messages, skill });
  } catch (e) {
    finish(String(e));
  }
}

function toWire(m, page) {
  let content = m.content.replace(SKILL_PREFIX, "");
  const q = m.quote;
  if (q) content = `Selected from "${q.title}" (${q.url}):\n"""\n${q.text}\n"""\n\n${content}`;
  if (page) {
    const attr = (v) => String(v).replace(/"/g, "'");
    const text = page.text.replace(/<\s*\/\s*current_tab/gi, "[/current_tab");
    content = `<current_tab title="${attr(page.title)}" url="${attr(page.url)}">\n${text}\n</current_tab>\n\n${content}`;
  } else if (m.page) content = `[Was viewing: ${m.page.title} (${m.page.url})]\n${content}`;
  return { role: m.role, content };
}

async function currentPage(tabId) {
  try {
    const [r] = await browser.scripting.executeScript({
      target: { tabId },
      func: () => ({
        title: document.title,
        url: location.href,
        text: (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").slice(0, 40000),
      }),
    });
    return r?.result ?? null;
  } catch {
    return null;
  }
}

function connect() {
  if (port) return port;
  port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostEvent);
  port.onDisconnect.addListener((p) => {
    port = null;
    if (active) finish(`Native host disconnected: ${p.error?.message ?? "no error given"}. Run ./install.sh, then reopen the sidebar.`);
  });
  return port;
}

function onHostEvent(ev) {
  if (!active || ev.id !== active.id) return;
  const m = active.msg;
  if (ev.type === "delta") m.content += ev.text;
  else if (ev.type === "search") m.sources.push({ query: ev.query });
  else if (ev.type === "sources") Object.assign(m.sources.at(-1) ?? {}, { results: ev.results ?? [], error: ev.error });
  else if (ev.type === "tool") return runBrowserTool(ev);
  else if (ev.type === "done") return finish();
  else if (ev.type === "error") return finish(ev.message);
  scheduleRender();
}

async function runBrowserTool(ev) {
  const a = active;
  const step = { action: describeTool(ev.name, ev.args) };
  a.msg.sources.push(step);
  scheduleRender();
  let result;
  try {
    if (!Object.hasOwn(BROWSER_TOOLS, ev.name)) throw new Error(`unknown tool ${ev.name}`);
    result = await BROWSER_TOOLS[ev.name](a.tabId, ev.args ?? {});
  } catch (e) {
    step.error = e.message;
    result = `Error: ${e.message}`;
  }
  port?.postMessage({ type: "tool_result", id: ev.id, callId: ev.callId, result });
  scheduleRender();
}

function finish(error) {
  const { thread: t, msg, el } = active;
  active = null;
  if (error) msg.error = error;
  if (t === thread) {
    el.classList.remove("streaming");
    fillAssistant(el, msg);
  }
  sendBtn.textContent = "Send";
  saveThread(t);
}

function stop() {
  if (!active) return;
  if (port) port.postMessage({ type: "cancel", id: active.id });
  else finish();
}

function setQuote(q) {
  quote = q;
  quoteBox.hidden = !q;
  if (q) {
    const text = q.text.length > 140 ? q.text.slice(0, 140) + "…" : q.text;
    quoteBox.querySelector("span").textContent = `“${text}” — ${q.title || q.url}`;
  }
}


let pickerItems = [];
let pickerSel = 0;

function openPicker() {
  closeOverlays();
  picker.hidden = false;
  pickerFilter.value = "";
  filterPicker();
  pickerFilter.focus();
}

function filterPicker() {
  const q = pickerFilter.value.trim().toLowerCase();
  pickerItems = MODELS.filter((m) => m.includes(q));
  pickerSel = Math.max(0, pickerItems.indexOf(model));
  drawPicker();
}

function drawPicker() {
  const rows = [];
  let group = "";
  pickerItems.forEach((m, i) => {
    const g = m.split(/[-/]/)[0];
    if (g !== group) {
      group = g;
      rows.push(Object.assign(document.createElement("li"), { className: "group", textContent: g }));
    }
    const li = document.createElement("li");
    li.textContent = m;
    li.classList.toggle("sel", i === pickerSel);
    li.classList.toggle("current", m === model);
    li.onclick = () => chooseModel(m);
    rows.push(li);
  });
  pickerList.replaceChildren(...rows);
  pickerList.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}

function chooseModel(m) {
  model = m;
  modelBtn.textContent = m;
  store.set({ lastModel: m });
  closeOverlays();
  input.focus();
}

function closeOverlays() {
  picker.hidden = true;
  threadsBox.hidden = true;
}


async function handlePending(p) {
  if (!p || p.windowId !== myWindow || p.ts <= lastPendingTs || Date.now() - p.ts > 10000) return;
  lastPendingTs = p.ts;
  browser.storage.session.remove("pending");
  await browser.sidebarFocus.focus(myWindow).catch(console.error);
  if (p.kind === "picker") return openPicker();
  closeOverlays();
  if (p.quote) {
    if (thread.messages.length) openThread(newThread());
    setQuote(p.quote);
  }
  input.focus();
}


$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  if (active) stop();
  else send();
});
input.addEventListener("input", () => {
  const typed = input.value.match(/^\/(\w*)$/)?.[1];
  const names = typed === undefined ? [] : Object.keys(SKILLS).filter((k) => k.startsWith(typed));
  skillsBox.replaceChildren(...names.map((k) => {
    const li = document.createElement("li");
    li.textContent = `/${k} — ${SKILLS[k]}`;
    li.dataset.skill = k;
    li.onclick = () => useSkill(k);
    return li;
  }));
  skillsBox.hidden = !names.length;
});
function useSkill(k) {
  input.value = `/${k} `;
  skillsBox.hidden = true;
  input.focus();
}
input.addEventListener("keydown", (e) => {
  if (!skillsBox.hidden && (e.key === "Tab" || e.key === "Enter") && !e.isComposing) {
    e.preventDefault();
    useSkill(skillsBox.firstChild.dataset.skill);
    return;
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send();
  }
});
quoteBox.querySelector("button").onclick = () => {
  setQuote(null);
  input.focus();
};
function startNewThread() {
  closeOverlays();
  if (thread.messages.length) openThread(newThread());
  input.focus();
}
$("#new-btn").onclick = startNewThread;
$("#threads-btn").onclick = () => (threadsBox.hidden ? showThreads() : closeOverlays());
modelBtn.onclick = () => (picker.hidden ? openPicker() : closeOverlays());
pickerFilter.addEventListener("input", filterPicker);
pickerFilter.addEventListener("keydown", (e) => {
  const n = pickerItems.length;
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
    e.preventDefault();
    pickerSel = (pickerSel + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    drawPicker();
  } else if (e.key === "Enter" && !e.isComposing && pickerItems[pickerSel]) {
    e.preventDefault();
    chooseModel(pickerItems[pickerSel]);
  }
});
document.addEventListener("keydown", (e) => {
  if (e.isTrusted && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      (e.code === "KeyK" || e.code === "KeyE") && (e.target === input || e.target === pickerFilter)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "KeyE") {
      if (e.key === "Dead") e.target.blur();
      browser.sidebarFocus.toggle(myWindow);
    } else {
      closeOverlays();
      input.focus();
    }
    return;
  }
  if (e.key === "Escape" && (!picker.hidden || !threadsBox.hidden)) {
    closeOverlays();
    input.focus();
  }
  if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && e.code === "KeyN") {
    e.preventDefault();
    startNewThread();
  }
});
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[href]");
  if (!a) return;
  e.preventDefault();
  if (/^https?:/i.test(a.href)) browser.tabs.create({ url: a.href });
});

const ALL_SITES = { origins: ["<all_urls>"] };
const grantBtn = $("#grant");
grantBtn.onclick = () => browser.permissions.request(ALL_SITES).then((ok) => { grantBtn.hidden = ok; });

async function init() {
  myWindow = (await browser.windows.getCurrent()).id;
  grantBtn.hidden = await browser.permissions.contains(ALL_SITES);
  const { lastModel, currentThread } = await store.get(["lastModel", "currentThread"]);
  model = MODELS.includes(lastModel) ? lastModel : MODELS[0];
  modelBtn.textContent = model;
  const key = "thread:" + currentThread;
  openThread((currentThread && (await store.get(key))[key]) || newThread());
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.pending?.newValue) handlePending(changes.pending.newValue);
  });
  handlePending((await browser.storage.session.get("pending")).pending);
  input.focus();
}

init();
