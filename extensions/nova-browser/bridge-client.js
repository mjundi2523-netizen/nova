const PAGE_SOURCE = "nova-browser-page";
const EXTENSION_SOURCE = "nova-browser-extension";
const RELAY_VERSION = 1;

if (hasRuntime()) {
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== globalThis.location.origin) return;
    const message = event.data;
    if (!message || message.source !== PAGE_SOURCE || message.relayVersion !== RELAY_VERSION) return;
    if (message.type === "ping") {
      announceReady();
      return;
    }
    if (message.type !== "command" || !validDispatchId(message.dispatchId)) return;
    void relay(message);
  });
  announceReady();
}

async function relay(message) {
  let outcome;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "nova-browser-command",
      command: message.command,
    });
    if (!response || typeof response.ok !== "boolean") {
      throw codedError("Browser worker returned an invalid response.", "browser_bridge_invalid_result");
    }
    outcome = response;
  } catch (error) {
    outcome = {
      ok: false,
      error: {
        code: safeCode(error?.code),
        message: String(error?.message || "Browser command failed.").slice(0, 240),
      },
    };
  }
  window.postMessage({
    source: EXTENSION_SOURCE,
    type: "result",
    relayVersion: RELAY_VERSION,
    dispatchId: message.dispatchId,
    outcome,
  }, globalThis.location.origin);
}

function announceReady() {
  window.postMessage({
    source: EXTENSION_SOURCE,
    type: "ready",
    relayVersion: RELAY_VERSION,
  }, globalThis.location.origin);
}

function hasRuntime() {
  return Boolean(globalThis.chrome?.runtime?.id && typeof globalThis.chrome.runtime.sendMessage === "function");
}

function validDispatchId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{8,128}$/u.test(value);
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
