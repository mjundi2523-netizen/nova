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
  "F1", "F2", "F3", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
  "A",
  "C",
  "F",
  "L",
  "N",
  "P",
  "R",
  "S",
  "T",
  "V",
  "W",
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
  ["screen.capture_desktop", safeAction()],
  ["screen.capture_active_window", safeAction()],
  ["screen.get_display_info", safeAction()],
  ["screen.get_cursor_position", safeAction()],
  ["mouse.get_position", safeAction()],
  ["mouse.move_absolute", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { x: requiredCoordinate, y: requiredCoordinate },
  }],
  ["mouse.move_relative", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { dx: requiredOffset, dy: requiredOffset },
  }],
  ["mouse.click", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { button: optionalMouseButton },
  }],
  ["mouse.double_click", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { button: optionalMouseButton },
  }],
  ["mouse.right_click", safeAction()],
  ["mouse.middle_click", safeAction()],
  ["mouse.scroll", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { delta: requiredScrollDelta },
  }],
  ["mouse.drag", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: {
      x: requiredCoordinate,
      y: requiredCoordinate,
      toX: requiredCoordinate,
      toY: requiredCoordinate,
      button: optionalMouseButton,
      durationMs: optionalDuration,
    },
  }],
  ["uia.inspect_active_window", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { maxResults: optionalResultLimit },
  }],
  ["uia.find", uiaAction(DESKTOP_PERMISSIONS.SAFE)],
  ["uia.focus", uiaAction(DESKTOP_PERMISSIONS.SAFE)],
  ["uia.invoke", uiaAction(DESKTOP_PERMISSIONS.SAFE)],
  ["uia.set_value", uiaAction(DESKTOP_PERMISSIONS.WRITE, {
    value: requiredText,
  })],
  ["uia.select", uiaAction(DESKTOP_PERMISSIONS.SAFE)],
  ["system.get_info", safeAction()],
  ["system.get_resource_usage", safeAction()],
  ["process.list", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { limit: optionalProcessLimit },
  }],
  ["process.get", {
    permission: DESKTOP_PERMISSIONS.SAFE,
    fields: { id: optionalProcessId, name: optionalProcessName },
    validate: requireProcessSelector,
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
        `${normalized.tool}.${normalized.action} is intentionally unavailable in Desktop Control.`,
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
  definition.validate?.(normalized);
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
    capture_desktop: "Capturing desktop",
    capture_active_window: "Capturing active window",
    get_display_info: "Reading displays",
    get_cursor_position: "Reading cursor",
    get_position: "Reading cursor",
    move_absolute: "Moving cursor",
    move_relative: "Moving cursor",
    click: "Clicking",
    double_click: "Double-clicking",
    right_click: "Right-clicking",
    middle_click: "Middle-clicking",
    scroll: "Scrolling",
    drag: "Dragging",
    inspect_active_window: "Inspecting active window",
    find: "Finding UI control",
    invoke: "Invoking UI control",
    set_value: "Editing UI value",
    select: "Selecting UI control",
    get_info: "Reading system info",
    get_resource_usage: "Reading resource usage",
    list: "Listing processes",
    get: "Reading process",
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
    capture_desktop: "Captured desktop",
    capture_active_window: "Captured active window",
    get_display_info: "Read displays",
    get_cursor_position: "Read cursor",
    get_position: "Read cursor",
    move_absolute: "Moved cursor",
    move_relative: "Moved cursor",
    click: "Clicked",
    double_click: "Double-clicked",
    right_click: "Right-clicked",
    middle_click: "Middle-clicked",
    scroll: "Scrolled",
    drag: "Dragged",
    inspect_active_window: "Inspected active window",
    find: "Found UI control",
    invoke: "Invoked UI control",
    set_value: "Edited UI value",
    select: "Selected UI control",
    get_info: "Read system info",
    get_resource_usage: "Read resource usage",
    list: "Listed processes",
    get: "Read process",
  };
  const detail = request.target ||
    (request.url ? new URL(request.url).hostname : null) ||
    (request.keys ? request.keys.join("+") : null) ||
    (request.level !== undefined ? `${request.level}%` : null) ||
    request.path || null;
  const selector = request.name || request.automationId || request.controlType ||
    (request.x !== undefined && request.y !== undefined ? `${request.x},${request.y}` : null);
  return [verb[request.action] || request.action, detail || selector].filter(Boolean).join(" ");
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

function uiaAction(permission, extraFields = {}) {
  return {
    permission,
    fields: {
      name: optionalSelectorText,
      automationId: optionalSelectorText,
      controlType: optionalControlType,
      match: optionalMatchMode,
      maxResults: optionalResultLimit,
      ...extraFields,
    },
    validate: requireUiaSelector,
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

function requiredCoordinate(value, field) {
  if (!Number.isInteger(value) || value < -100_000 || value > 100_000) {
    throw new DesktopToolError(`${field} must be an integer desktop coordinate.`);
  }
  return value;
}

function requiredOffset(value, field) {
  if (!Number.isInteger(value) || value < -20_000 || value > 20_000) {
    throw new DesktopToolError(`${field} must be an integer from -20000 through 20000.`);
  }
  return value;
}

function requiredScrollDelta(value, field) {
  if (!Number.isInteger(value) || value === 0 || value < -12_000 || value > 12_000) {
    throw new DesktopToolError(`${field} must be a non-zero integer from -12000 through 12000.`);
  }
  return value;
}

function optionalMouseButton(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const button = requiredString(value, field, 12).toLowerCase();
  if (!["left", "right", "middle"].includes(button)) {
    throw new DesktopToolError(`${field} must be left, right, or middle.`);
  }
  return button;
}

function optionalDuration(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 50 || value > 5_000) {
    throw new DesktopToolError(`${field} must be an integer from 50 through 5000.`);
  }
  return value;
}

function optionalSelectorText(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const text = requiredString(value, field, 240);
  if (/\p{Cc}/u.test(text)) throw new DesktopToolError(`${field} contains control characters.`);
  return text;
}

function optionalControlType(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const type = requiredString(value, field, 40);
  if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(type)) {
    throw new DesktopToolError(`${field} contains unsupported characters.`);
  }
  return type;
}

function optionalMatchMode(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const mode = requiredString(value, field, 12).toLowerCase();
  if (!["exact", "contains"].includes(mode)) {
    throw new DesktopToolError(`${field} must be exact or contains.`);
  }
  return mode;
}

function optionalResultLimit(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new DesktopToolError(`${field} must be an integer from 1 through 100.`);
  }
  return value;
}

function optionalProcessLimit(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 200) {
    throw new DesktopToolError(`${field} must be an integer from 1 through 200.`);
  }
  return value;
}

function optionalProcessId(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1) {
    throw new DesktopToolError(`${field} must be a positive integer.`);
  }
  return value;
}

function optionalProcessName(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const name = requiredString(value, field, 160);
  if (!/^[\p{L}\p{N}._ -]+$/u.test(name)) {
    throw new DesktopToolError(`${field} contains unsupported characters.`);
  }
  return name;
}

function requireUiaSelector(request) {
  if (!request.name && !request.automationId && !request.controlType) {
    throw new DesktopToolError("UI Automation actions require a name, automationId, or controlType selector.");
  }
}

function requireProcessSelector(request) {
  if ((request.id === undefined) === (request.name === undefined)) {
    throw new DesktopToolError("process.get requires exactly one of id or name.");
  }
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
