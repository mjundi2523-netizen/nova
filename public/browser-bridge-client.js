const PAGE_SOURCE = "nova-browser-page";
const EXTENSION_SOURCE = "nova-browser-extension";
const PROTOCOL_VERSION = 1;
const RELAY_VERSION = 1;
const RETRY_MS = 1_000;
const DISPATCH_TIMEOUT_MS = 4_000;

export function startBrowserBridgeClient({
  windowObject = globalThis.window,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  createId = () => crypto.randomUUID(),
} = {}) {
  if (!windowObject || !fetchImpl) return { stop() {} };

  const clientId = `nova-page-${createId()}`;
  const pending = new Map();
  let extensionReady = false;
  let running = false;
  let stopped = false;

  const onMessage = (event) => {
    if (event.source !== windowObject || event.origin !== globalThis.location.origin) return;
    const message = event.data;
    if (!message || message.source !== EXTENSION_SOURCE || message.relayVersion !== RELAY_VERSION) return;
    if (message.type === "ready") {
      extensionReady = true;
      if (!running) void run();
      return;
    }
    if (message.type !== "result") return;
    const deferred = pending.get(message.dispatchId);
    if (!deferred) return;
    pending.delete(message.dispatchId);
    clearTimeout(deferred.timer);
    deferred.resolve(message.outcome);
  };

  windowObject.addEventListener("message", onMessage);
  windowObject.postMessage({
    source: PAGE_SOURCE,
    type: "ping",
    relayVersion: RELAY_VERSION,
  }, globalThis.location.origin);

  async function run() {
    if (running || stopped || !extensionReady) return;
    running = true;
    let session = null;
    while (!stopped && extensionReady) {
      let stage = "register";
      try {
        if (!session) session = await register();
        stage = "next";
        const response = await fetchImpl("/api/browser-bridge/next", {
          headers: bridgeHeaders(session),
        });
        if (response.status === 401) {
          session = null;
          continue;
        }
        if (response.status === 204) continue;
        if (!response.ok) throw new Error(`Nova poll failed (${response.status}).`);
        const command = await response.json();
        stage = "extension";
        const outcome = await dispatch(command);
        stage = "result";
        const report = await fetchImpl("/api/browser-bridge/result", {
          method: "POST",
          headers: { ...bridgeHeaders(session), "Content-Type": "application/json" },
          body: JSON.stringify({ commandId: command.id, ...outcome }),
        });
        if (report.status === 401) session = null;
        else if (!report.ok) throw new Error(`Nova report failed (${report.status}).`);
      } catch (error) {
        void reportDiagnostic(clientId, stage, error, fetchImpl);
        session = null;
        await delay(RETRY_MS);
      }
    }
    running = false;
  }

  async function register() {
    const response = await fetchImpl("/api/browser-bridge/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId,
        clientKind: "page",
        browserFamily: detectBrowserFamily(),
        protocolVersion: PROTOCOL_VERSION,
      }),
    });
    if (!response.ok) throw new Error(`Nova registration failed (${response.status}).`);
    return { clientId, ...(await response.json()) };
  }

  function dispatch(command) {
    const dispatchId = `dispatch-${createId()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(dispatchId);
        resolve({
          ok: false,
          error: {
            code: "browser_bridge_timeout",
            message: "Chrome extension did not answer the browser command in time.",
          },
        });
      }, DISPATCH_TIMEOUT_MS);
      pending.set(dispatchId, { resolve, timer });
      windowObject.postMessage({
        source: PAGE_SOURCE,
        type: "command",
        relayVersion: RELAY_VERSION,
        dispatchId,
        command,
      }, globalThis.location.origin);
    });
  }

  return {
    stop() {
      stopped = true;
      windowObject.removeEventListener("message", onMessage);
      for (const deferred of pending.values()) {
        clearTimeout(deferred.timer);
        deferred.resolve({
          ok: false,
          error: { code: "browser_bridge_stopped", message: "Browser bridge stopped." },
        });
      }
      pending.clear();
    },
  };
}

async function reportDiagnostic(clientId, stage, error, fetchImpl) {
  try {
    await fetchImpl("/api/browser-bridge/diagnostic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId,
        stage,
        name: String(error?.name || "Error").slice(0, 40),
        message: String(error?.message || "Browser bridge client failed.").slice(0, 240),
      }),
    });
  } catch { }
}

function bridgeHeaders(session) {
  return {
    "X-Nova-Browser-Client": session.clientId,
    Authorization: `Bearer ${session.token}`,
  };
}

function detectBrowserFamily() {
  if (/Edg\//u.test(globalThis.navigator?.userAgent || "")) return "edge";
  return "chrome";
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
