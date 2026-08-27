export const DESKTOP_PERMISSIONS = Object.freeze({
  SAFE: "safe",
  WRITE: "write",
  PRIVILEGED: "privileged",
  DESTRUCTIVE: "destructive",
});

const HOTKEY_KEYS = new Set([
  "ALT",
  "CTRL",
  "SHIFT",
  "WIN",
  "TAB",
  "ENTER",
  "ESC",
  "SPACE",
  "BACKSPACE",
  "DELETE",
  "HOME",
  "END",
  "PAGEUP",
  "PAGEDOWN",
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "F4",
  "A",
  "C",
  "S",
  "V",
  "X",
  "Y",
  "Z",
]);

const ACTIONS = new Map([
  ["applications.open", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { target: requiredAlias, path: optionalPath },
  }],
  ["browser.open_url", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { url: requiredUrl },
  }],
  ["keyboard.type_text", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { text: requiredText },
  }],
  ["keyboard.hotkey", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { keys: requiredHotkey },
  }],
  ["clipboard.copy_text", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { text: requiredText },
  }],
  ["clipboard.set_clipboard", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { text: requiredText },
  }],
  ["clipboard.read_clipboard", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: {},
  }],
  ["windows.focus", windowAction()],
  ["windows.minimize", windowAction()],
  ["windows.maximize", windowAction()],
  ["windows.restore", windowAction()],
  ["windows.close", windowAction()],
  ["media.volume_up", safeAction()],
  ["media.volume_down", safeAction()],
  ["media.set_volume", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { level: requiredPercentage },
  }],
  ["media.mute", safeAction()],
  ["media.play_pause", safeAction()],
  ["media.next", safeAction()],
  ["media.previous", safeAction()],
  ["filesystem.open_folder", pathAction()],
  ["filesystem.open_file", pathAction()],
  ["filesystem.exists", pathAction()],
  ["filesystem.list_folder", pathAction()],
  ["filesystem.delete", {
    permission: DESKTOP_PERMISSIONS.DESTRUCTIVE,
    fields: { path: requiredPath },
    unavailable: true,
  }],
  ["terminal.open", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { path: optionalPath },
  }],
  ["system.shutdown", {
    permission: DESKTOP_PERMISSIONS.DESTRUCTIVE,
    fields: {},
  }],
  ["system.restart", {
    permission: DESKTOP_PERMISSIONS.DESTRUCTIVE,
    fields: {},
  }],
]);

export class DesktopToolError extends Error {
  constructor(message, { code = "desktop_tool_error", statusCode = 400 } = {}) {
    super(message);
    this.name = "DesktopToolError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class DesktopToolRouter {
  constructor({ adapters, auditLog, now = () => new Date() }) {
    this.adapters = adapters;
    this.auditLog = auditLog;
    this.now = now;
    this.status = {
      state: "ready",
      action: null,
      lastAction: null,
      updatedAt: now().toISOString(),
    };
  }

  snapshot() {
    return { ...this.status };
  }

  async execute(request, { confirmed = false, explicitIntent = true } = {}) {
    const normalized = validateDesktopRequest(request);
    const definition = ACTIONS.get(`${normalized.tool}.${normalized.action}`);

    if (definition.permission === DESKTOP_PERMISSIONS.WRITE && !explicitIntent) {
      return this.confirmationRequired(normalized, "clear-intent-required");
    }
    if (
      [DESKTOP_PERMISSIONS.PRIVILEGED, DESKTOP_PERMISSIONS.DESTRUCTIVE]
        .includes(definition.permission) &&
      !confirmed
    ) {
      await this.auditLog?.write(normalized, "confirmation-required");
      return this.confirmationRequired(normalized, "confirmation-required");
    }
    if (definition.unavailable) {
      throw new DesktopToolError(
        `${normalized.tool}.${normalized.action} is intentionally unavailable in Desktop Control v0.2.`,
        { code: "action_unavailable", statusCode: 501 },
      );
    }

    const adapter = this.adapters[normalized.tool];
    if (!adapter || typeof adapter.execute !== "function") {
      throw new DesktopToolError(`Desktop tool is unavailable: ${normalized.tool}`, {
        code: "tool_unavailable",
        statusCode: 501,
      });
    }

    const label = describeDesktopAction(normalized, { progressive: true });
    this.status = {
      ...this.status,
      state: "running",
      action: label,
      updatedAt: this.now().toISOString(),
    };

    try {
      const result = await adapter.execute(normalized.action, normalized);
      const completedLabel = describeDesktopAction(normalized);
      this.status = {
        state: "ready",
        action: null,
        lastAction: completedLabel,
        updatedAt: this.now().toISOString(),
      };
      await this.auditLog?.write(normalized, "completed");
      return {
        ok: true,
        status: "completed",
        request: normalized,
        result: result ?? null,
        description: completedLabel,
      };
    } catch (error) {
      this.status = {
        state: "error",
        action: null,
        lastAction: `Failed: ${describeDesktopAction(normalized, { progressive: true })}`,
        updatedAt: this.now().toISOString(),
      };
      await this.auditLog?.write(normalized, "failed", { code: error.code || "execution_error" });
      throw error;
    }
  }

  confirmationRequired(request, reason) {
    return {
      ok: false,
      status: "confirmation-required",
      reason,
      request,
      confirmationPhrase: confirmationPhrase(request),
      description: describeDesktopAction(request),
    };
  }
}

export function validateDesktopRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new DesktopToolError("Desktop tool request must be an object.");
  }
  if (typeof request.tool !== "string" || typeof request.action !== "string") {
    throw new DesktopToolError("Desktop tool and action are required.");
  }

  const key = `${request.tool}.${request.action}`;
  const definition = ACTIONS.get(key);
  if (!definition) {
    throw new DesktopToolError(`Unsupported desktop action: ${key}`, {
      code: "unsupported_action",
    });
  }
  if (request.permission !== definition.permission) {
    throw new DesktopToolError(
      `Permission mismatch for ${key}; expected ${definition.permission}.`,
      { code: "permission_mismatch" },
    );
  }

  const allowed = new Set(["tool", "action", "permission", ...Object.keys(definition.fields)]);
  for (const field of Object.keys(request)) {
    if (!allowed.has(field)) {
      throw new DesktopToolError(`Unsupported parameter for ${key}: ${field}`, {
        code: "unsupported_parameter",
      });
    }
  }

  const normalized = {
    tool: request.tool,
    action: request.action,
    permission: definition.permission,
  };
  for (const [field, validator] of Object.entries(definition.fields)) {
    const value = validator(request[field], field);
    if (value !== undefined) normalized[field] = value;
  }
  return normalized;
}

export function describeDesktopAction(request, { progressive = false } = {}) {
  const verb = progressive ? {
    open: "Opening",
    open_url: "Opening",
    type_text: "Typing text",
    hotkey: "Sending shortcut",
    copy_text: "Updating clipboard",
    set_clipboard: "Updating clipboard",
    read_clipboard: "Reading clipboard",
    focus: "Focusing window",
    minimize: "Minimizing window",
    maximize: "Maximizing window",
    restore: "Restoring window",
    close: "Closing window",
    volume_up: "Raising volume",
    volume_down: "Lowering volume",
    set_volume: "Setting volume",
    mute: "Toggling mute",
    play_pause: "Toggling playback",
    next: "Next media",
    previous: "Previous media",
    open_folder: "Opening folder",
    open_file: "Opening file",
    exists: "Checking path",
    list_folder: "Listing folder",
    delete: "Deleting path",
    shutdown: "Shutting down PC",
    restart: "Restarting PC",
  } : {
    open: "Opened",
    open_url: "Opened",
    type_text: "Typed text",
    hotkey: "Sent shortcut",
    copy_text: "Updated clipboard",
    set_clipboard: "Updated clipboard",
    read_clipboard: "Read clipboard",
    focus: "Focused window",
    minimize: "Minimized window",
    maximize: "Maximized window",
    restore: "Restored window",
    close: "Closed window",
    volume_up: "Raised volume",
    volume_down: "Lowered volume",
    set_volume: "Set volume",
    mute: "Toggled mute",
    play_pause: "Toggled playback",
    next: "Skipped to next media",
    previous: "Returned to previous media",
    open_folder: "Opened folder",
    open_file: "Opened file",
    exists: "Checked path",
    list_folder: "Listed folder",
    delete: "Deleted path",
    shutdown: "Shut down PC",
    restart: "Restarted PC",
  };
  const detail = request.target ||
    (request.url ? new URL(request.url).hostname : null) ||
    (request.keys ? request.keys.join("+") : null) ||
    (request.level !== undefined ? `${request.level}%` : null) ||
    request.path || null;
  return [verb[request.action] || request.action, detail].filter(Boolean).join(" ");
}

function safeAction() {
  return { permission: DESKTOP_PERMISSIONS.SAFE, fields: {} };
}

function windowAction() {
  return {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { target: optionalWindowTarget },
  };
}

function pathAction() {
  return {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { path: requiredPath },
  };
}

function requiredAlias(value, field) {
  const alias = requiredString(value, field, 160).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(alias)) {
    throw new DesktopToolError(`${field} must be a configured application alias.`);
  }
  return alias;
}

function optionalWindowTarget(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const target = requiredString(value, field, 120);
  if (/\p{Cc}/u.test(target)) {
    throw new DesktopToolError(`${field} contains control characters.`);
  }
  return target;
}

function requiredPath(value, field) {
  const input = requiredString(value, field, 2048);
  if (input.includes("\0")) throw new DesktopToolError(`${field} contains a null byte.`);
  return input;
}

function optionalPath(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredPath(value, field);
}

function requiredText(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw new DesktopToolError(`${field} must be non-empty text.`);
  }
  if (value.length > 10_000) {
    throw new DesktopToolError(`${field} is too long (maximum 10000 characters).`);
  }
  return value;
}

function requiredPercentage(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new DesktopToolError(`${field} must be an integer from 0 through 100.`);
  }
  return value;
}

function requiredUrl(value, field) {
  const input = requiredString(value, field, 2048);
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new DesktopToolError(`${field} must be a valid URL.`);
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new DesktopToolError("Only HTTP and HTTPS URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new DesktopToolError("URLs containing credentials are not allowed.");
  }
  return url.href;
}

function requiredHotkey(value, field) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) {
    throw new DesktopToolError(`${field} must contain one to four keys.`);
  }
  const keys = value.map((key) => requiredString(key, field, 12).toUpperCase());
  if (keys.some((key) => !HOTKEY_KEYS.has(key))) {
    throw new DesktopToolError(`${field} contains an unsupported key.`);
  }
  if (new Set(keys).size !== keys.length) {
    throw new DesktopToolError(`${field} cannot contain duplicate keys.`);
  }
  return keys;
}

function requiredString(value, field, maximum) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new DesktopToolError(`${field} must be a non-empty string.`);
  }
  const normalized = value.trim();
  if (normalized.length > maximum) {
    throw new DesktopToolError(`${field} is too long.`);
  }
  return normalized;
}

function confirmationPhrase(request) {
  if (request.tool === "system" && request.action === "shutdown") {
    return "konfirmasi matikan pc";
  }
  if (request.tool === "system" && request.action === "restart") {
    return "konfirmasi restart pc";
  }
  const target = request.target || request.path || request.action;
  return `konfirmasi ${request.action === "delete" ? "hapus" : request.action} ${target}`
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}
