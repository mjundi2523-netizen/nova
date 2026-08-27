import { randomBytes, randomUUID } from "node:crypto";

import { DesktopToolError } from "../tools/router.js";

const CLIENT_ID_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/u;
const BROWSER_FAMILIES = new Set(["chrome", "brave", "edge", "chromium"]);
const CLIENT_KINDS = new Set(["legacy", "page"]);
const ALLOWED_COMMANDS = new Set([
  "list_tabs",
  "create_tab",
  "activate_tab",
  "close_tabs",
  "reload_tab",
  "back_tab",
  "forward_tab",
]);

export class BrowserBridge {
  constructor({
    protectedOrigins = [],
    commandTimeoutMs = 5_000,
    pollTimeoutMs = 20_000,
    clientTtlMs = 45_000,
    now = () => Date.now(),
    createId = () => randomUUID(),
    createToken = () => randomBytes(32).toString("base64url"),
  } = {}) {
    this.protectedOrigins = [...protectedOrigins];
    this.commandTimeoutMs = commandTimeoutMs;
    this.pollTimeoutMs = pollTimeoutMs;
    this.clientTtlMs = clientTtlMs;
    this.now = now;
    this.createId = createId;
    this.createToken = createToken;
    this.clients = new Map();
    this.pending = new Map();
    this.lastDiagnostic = null;
  }

  register({ clientId, clientKind = "legacy", browserFamily = "chromium", protocolVersion }) {
    const normalizedId = validateClientId(clientId);
    if (protocolVersion !== 1) {
      throw bridgeError("Unsupported Nova browser bridge protocol.", "browser_bridge_protocol_mismatch", 409);
    }
    const family = String(browserFamily || "chromium").toLowerCase();
    if (!BROWSER_FAMILIES.has(family)) {
      throw bridgeError("Unsupported browser family.", "browser_bridge_browser_unsupported");
    }
    const kind = String(clientKind || "legacy").toLowerCase();
    if (!CLIENT_KINDS.has(kind)) {
      throw bridgeError("Unsupported browser bridge client kind.", "browser_bridge_client_unsupported");
    }
    const existing = this.clients.get(normalizedId);
    if (existing && existing.browserFamily === family && existing.clientKind === kind) {
      existing.lastSeenAt = this.now();
      return registrationResult(existing, this.protectedOrigins, this.pollTimeoutMs);
    }
    this.disconnectClient(normalizedId, "Browser bridge client changed identity.");
    const client = {
      id: normalizedId,
      token: this.createToken(),
      clientKind: kind,
      browserFamily: family,
      registeredAt: this.now(),
      lastSeenAt: this.now(),
      queue: [],
      waiter: null,
    };
    this.clients.set(normalizedId, client);
    return registrationResult(client, this.protectedOrigins, this.pollTimeoutMs);
  }

  async next({ clientId, token }, { signal = null } = {}) {
    const client = this.authenticate(clientId, token);
    client.lastSeenAt = this.now();
    if (client.queue.length > 0) return client.queue.shift();
    if (client.waiter) client.waiter.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value, { seen = true } = {}) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (client.waiter?.resolve === finish) client.waiter = null;
        if (seen) client.lastSeenAt = this.now();
        resolve(value);
      };
      const onAbort = () => finish(null, { seen: false });
      const timer = setTimeout(() => finish(null), this.pollTimeoutMs);
      timer.unref?.();
      client.waiter = { resolve: finish };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  complete({ clientId, token, commandId, ok, result, error }) {
    const client = this.authenticate(clientId, token);
    client.lastSeenAt = this.now();
    const pending = this.pending.get(String(commandId || ""));
    if (!pending || pending.clientId !== client.id) {
      throw bridgeError("Browser bridge command is no longer pending.", "browser_bridge_command_stale", 404);
    }
    this.pending.delete(pending.id);
    clearTimeout(pending.timer);
    if (ok === true) {
      pending.resolve(result ?? null);
    } else {
      pending.reject(bridgeError(
        safeErrorMessage(error?.message),
        safeErrorCode(error?.code),
        502,
      ));
    }
    return { accepted: true };
  }

  async request(action, payload = {}) {
    if (!ALLOWED_COMMANDS.has(action)) {
      throw bridgeError(`Unsupported browser bridge command: ${action}`, "browser_bridge_action_unsupported");
    }
    const client = this.activeClient();
    if (!client) {
      throw bridgeError(
        "Nova Browser Bridge is not connected to Chrome.",
        "browser_bridge_unavailable",
        503,
      );
    }
    const command = {
      id: this.createId(),
      action,
      payload,
      protectedOrigins: [...this.protectedOrigins],
      createdAt: new Date(this.now()).toISOString(),
    };
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.id);
        reject(bridgeError("Chrome did not answer the browser command in time.", "browser_bridge_timeout", 504));
      }, this.commandTimeoutMs);
      timer.unref?.();
      this.pending.set(command.id, {
        id: command.id,
        clientId: client.id,
        timer,
        resolve,
        reject,
      });
    });
    if (client.waiter) {
      const waiter = client.waiter;
      client.waiter = null;
      waiter.resolve(command);
    } else {
      client.queue.push(command);
    }
    return result;
  }

  snapshot() {
    const client = this.activeClient();
    const cutoff = this.now() - this.clientTtlMs;
    const recentClients = [...this.clients.values()]
      .filter((candidate) => candidate.lastSeenAt >= cutoff);
    return {
      connected: Boolean(client),
      browserFamily: client?.browserFamily || null,
      transport: client?.clientKind || null,
      clientCount: recentClients.length,
      readyClients: recentClients.filter((candidate) => Boolean(candidate.waiter)).length,
      queuedCommands: recentClients.reduce((total, candidate) => total + candidate.queue.length, 0),
      pendingCommands: this.pending.size,
      updatedAt: client ? new Date(client.lastSeenAt).toISOString() : null,
      lastDiagnostic: this.lastDiagnostic ? { ...this.lastDiagnostic } : null,
    };
  }

  recordDiagnostic({ clientId, stage, name, message }) {
    this.lastDiagnostic = {
      clientIdLength: validateClientId(clientId).length,
      stage: safeDiagnosticPart(stage, "unknown"),
      name: safeDiagnosticPart(name, "Error"),
      message: safeDiagnosticMessage(message),
      at: new Date(this.now()).toISOString(),
    };
    return { accepted: true };
  }

  authenticate(clientId, token) {
    const normalizedId = validateClientId(clientId);
    const client = this.clients.get(normalizedId);
    if (!client || typeof token !== "string" || token !== client.token) {
      throw bridgeError("Browser bridge authentication failed.", "browser_bridge_unauthorized", 401);
    }
    return client;
  }

  activeClient() {
    const cutoff = this.now() - this.clientTtlMs;
    return [...this.clients.values()]
      .filter((client) => client.lastSeenAt >= cutoff)
      .sort((left, right) =>
        Number(Boolean(right.waiter)) - Number(Boolean(left.waiter))
        || clientKindPriority(right.clientKind) - clientKindPriority(left.clientKind)
        || right.lastSeenAt - left.lastSeenAt)[0] || null;
  }

  disconnectClient(clientId, message) {
    const existing = this.clients.get(clientId);
    if (!existing) return;
    existing.waiter?.resolve(null);
    for (const pending of this.pending.values()) {
      if (pending.clientId !== clientId) continue;
      clearTimeout(pending.timer);
      this.pending.delete(pending.id);
      pending.reject(bridgeError(message, "browser_bridge_reconnected", 503));
    }
    this.clients.delete(clientId);
  }
}

function registrationResult(client, protectedOrigins, pollTimeoutMs) {
  return {
    protocolVersion: 1,
    token: client.token,
    protectedOrigins: [...protectedOrigins],
    pollTimeoutMs,
  };
}

function clientKindPriority(value) {
  return value === "page" ? 1 : 0;
}

function validateClientId(value) {
  const clientId = String(value || "").trim();
  if (!CLIENT_ID_PATTERN.test(clientId)) {
    throw bridgeError("Invalid browser bridge client id.", "browser_bridge_invalid_client");
  }
  return clientId;
}

function safeErrorCode(value) {
  const code = String(value || "browser_bridge_execution_failed");
  return /^[a-z0-9_]{3,80}$/u.test(code) ? code : "browser_bridge_execution_failed";
}

function safeErrorMessage(value) {
  const message = String(value || "Chrome could not complete the browser command.")
    .replace(/[\r\n\t]/gu, " ")
    .slice(0, 240);
  return message || "Chrome could not complete the browser command.";
}

function safeDiagnosticPart(value, fallback) {
  const part = String(value || "").replace(/[^a-zA-Z0-9_-]/gu, "").slice(0, 40);
  return part || fallback;
}

function safeDiagnosticMessage(value) {
  return safeErrorMessage(value)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, "Bearer [redacted]")
    .replace(/\b(token|password|api[_-]?key)\s*[=:]\s*[^\s,;]+/giu, "$1=[redacted]");
}

function bridgeError(message, code, statusCode = 400) {
  return new DesktopToolError(message, { code, statusCode });
}
