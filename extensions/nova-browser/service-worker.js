const ALLOWED_CONTROL_ORIGINS = new Set([
  "http://127.0.0.1:4310",
  "http://localhost:4310",
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "nova-browser-command" || !isAllowedSender(sender)) return false;
  executeCommand(message.command).then(sendResponse);
  return true;
});

async function executeCommand(command) {
  try {
    const result = await runCommand(command.action, command.payload || {}, command.protectedOrigins || []);
    return { ok: true, result };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: safeCode(error?.code),
        message: String(error?.message || "Browser command failed.").slice(0, 240),
      },
    };
  }
}

async function runCommand(action, payload, protectedOrigins) {
  if (action === "list_tabs") return { tabs: await listTabs() };
  if (action === "create_tab") {
    const url = validateHttpUrl(payload.url);
    const tab = await chrome.tabs.create({ url, active: true });
    return { tab: sanitizeTab(tab, tab.windowId) };
  }
  if (action === "activate_tab") {
    const tab = await requireTab(payload.tabId);
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return { tabId: String(tab.id) };
  }
  if (action === "close_tabs") {
    const ids = validateTabIds(payload.tabIds);
    const tabs = await Promise.all(ids.map((id) => requireTab(id)));
    for (const tab of tabs) assertNotProtected(tab, protectedOrigins, payload.allowProtected === true);
    await chrome.tabs.remove(tabs.map((tab) => tab.id));
    return { closedIds: tabs.map((tab) => String(tab.id)) };
  }
  if (["reload_tab", "back_tab", "forward_tab"].includes(action)) {
    const tab = await requireTab(payload.tabId);
    if (action !== "reload_tab") assertNotProtected(tab, protectedOrigins, payload.allowProtected === true);
    if (action === "reload_tab") await chrome.tabs.reload(tab.id);
    if (action === "back_tab") await chrome.tabs.goBack(tab.id);
    if (action === "forward_tab") await chrome.tabs.goForward(tab.id);
    return { tabId: String(tab.id) };
  }
  throw codedError("Unsupported browser command.", "browser_bridge_action_unsupported");
}

async function listTabs() {
  const [tabs, focusedWindow] = await Promise.all([
    chrome.tabs.query({}),
    chrome.windows.getLastFocused().catch(() => null),
  ]);
  return tabs.slice(0, 500).map((tab) => sanitizeTab(tab, focusedWindow?.id));
}

function sanitizeTab(tab, focusedWindowId) {
  return {
    id: String(tab.id),
    title: String(tab.title || "").slice(0, 500),
    url: String(tab.url || "").slice(0, 4096),
    active: Boolean(tab.active && tab.windowId === focusedWindowId),
    windowId: String(tab.windowId),
    index: Number.isInteger(tab.index) ? tab.index : 0,
  };
}

async function requireTab(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 0) throw codedError("Invalid browser tab id.", "browser_tab_invalid_id");
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!tab) throw codedError("Browser tab was not found.", "browser_tab_not_found");
  return tab;
}

function validateTabIds(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw codedError("Browser command requires 1 through 100 tab ids.", "browser_tab_invalid_id");
  }
  const ids = [...new Set(value.map((id) => Number(id)))];
  if (ids.some((id) => !Number.isInteger(id) || id < 0)) {
    throw codedError("Invalid browser tab id.", "browser_tab_invalid_id");
  }
  return ids;
}

function assertNotProtected(tab, protectedOrigins, allowed) {
  if (allowed) return;
  let origin = null;
  try { origin = new URL(tab.url || "").origin; } catch { }
  if (origin && protectedOrigins.includes(origin)) {
    throw codedError("Nova refused to modify its protected control tab.", "protected_browser_origin");
  }
}

function validateHttpUrl(value) {
  const url = new URL(String(value || ""));
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw codedError("Only HTTP(S) URLs without credentials are allowed.", "browser_url_invalid");
  }
  return url.href;
}

function isAllowedSender(sender) {
  try { return ALLOWED_CONTROL_ORIGINS.has(new URL(sender?.url || "").origin); }
  catch { return false; }
}

function safeCode(value) {
  const code = String(value || "browser_bridge_execution_failed");
  return /^[a-z0-9_]{3,80}$/u.test(code) ? code : "browser_bridge_execution_failed";
}

function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
