import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export class DesktopAuditLog {
  constructor({ filePath, now = () => new Date() }) {
    this.filePath = path.resolve(filePath);
    this.now = now;
  }

  async write(request, outcome = "completed", extra = {}) {
    const timestamp = formatTimestamp(this.now());
    const details = safeAuditDetails(request);
    const suffix = [
      ...Object.entries(details).map(([key, value]) => `${key}=${quoteAuditValue(value)}`),
      ...(outcome === "completed" ? [] : [`outcome=${quoteAuditValue(outcome)}`]),
      ...Object.entries(extra).map(([key, value]) => `${key}=${quoteAuditValue(value)}`),
    ];
    const line = `[${timestamp}] ${request.permission.toUpperCase()} ${request.tool}.${request.action}${suffix.length ? ` ${suffix.join(" ")}` : ""}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
  }

  async writeComputer(event, details = {}) {
    const allowedEvents = new Set([
      "task-started",
      "decision",
      "step",
      "verification",
      "guard-blocked",
      "task-completed",
      "task-cancelled",
      "task-paused",
      "task-blocked",
    ]);
    if (!allowedEvents.has(event)) throw new TypeError(`Unsupported computer audit event: ${event}`);
    const timestamp = formatTimestamp(this.now());
    const safe = {};
    copySafeInteger(safe, details, "step");
    copySafeInteger(safe, details, "goalLength");
    copySafeInteger(safe, details, "expectedLength");
    copySafeInteger(safe, details, "textLength");
    copySafeInteger(safe, details, "controlCount");
    copySafeInteger(safe, details, "durationMs");
    copySafeInteger(safe, details, "intentMs");
    copySafeInteger(safe, details, "agentReasoningMs");
    copySafeInteger(safe, details, "screenCaptureMs");
    copySafeInteger(safe, details, "visionReasoningMs");
    copySafeInteger(safe, details, "toolMs");
    copySafeInteger(safe, details, "verificationMs");
    copySafeInteger(safe, details, "totalMs");
    copySafeInteger(safe, details, "closeLimit");
    copySafeInteger(safe, details, "closeActions");
    copySafeInteger(safe, details, "limit");
    copySafeInteger(safe, details, "x");
    copySafeInteger(safe, details, "y");
    copySafeInteger(safe, details, "toX");
    copySafeInteger(safe, details, "toY");
    copySafeInteger(safe, details, "delta");
    copySafeString(safe, details, "action", 80);
    copySafeString(safe, details, "outcome", 40);
    copySafeString(safe, details, "taskId", 64);
    copySafeString(safe, details, "permission", 20);
    copySafeString(safe, details, "keys", 80);
    copySafeString(safe, details, "target", 80);
    copySafeString(safe, details, "host", 120);
    copySafeString(safe, details, "hostname", 253);
    copySafeString(safe, details, "tabId", 24);
    copySafeString(safe, details, "button", 20);
    copySafeString(safe, details, "controlType", 40);
    copySafeString(safe, details, "automationId", 80);
    copySafeString(safe, details, "errorCode", 80);
    copySafeString(safe, details, "guard", 80);
    copySafeString(safe, details, "goalHash", 24);
    copySafeString(safe, details, "expectedHash", 24);
    copySafeString(safe, details, "beforeProcess", 80);
    copySafeString(safe, details, "beforeSurface", 40);
    copySafeString(safe, details, "beforeTitleHash", 24);
    copySafeString(safe, details, "beforeFocusedControlHash", 24);
    copySafeString(safe, details, "afterProcess", 80);
    copySafeString(safe, details, "afterSurface", 40);
    copySafeString(safe, details, "afterTitleHash", 24);
    copySafeString(safe, details, "afterFocusedControlHash", 24);
    if (typeof details.windowChanged === "boolean") safe.windowChanged = details.windowChanged;
    if (typeof details.active === "boolean") safe.active = details.active;
    const suffix = Object.entries(safe)
      .map(([key, value]) => `${key}=${quoteAuditValue(value)}`)
      .join(" ");
    const line = `[${timestamp}] COMPUTER ${event}${suffix ? ` ${suffix}` : ""}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
  }
}

function formatTimestamp(date) {
  return date.toLocaleTimeString("en-GB", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
}

function copySafeInteger(target, source, key) {
  if (Number.isInteger(source[key])) target[key] = source[key];
}

function copySafeString(target, source, key, maxLength) {
  if (typeof source[key] === "string" && source[key].trim()) {
    target[key] = source[key].trim().slice(0, maxLength);
  }
}

export function safeAuditDetails(request) {
  if (request.tool === "keyboard" && request.action === "type_text") {
    return { length: request.text.length };
  }
  if (request.tool === "clipboard") {
    return request.text === undefined ? {} : { length: request.text.length };
  }
  if (request.tool === "browser") {
    return {
      ...(request.url ? { host: new URL(request.url).hostname } : {}),
      ...(request.hostname ? { hostname: request.hostname } : {}),
      ...(request.title ? { titleLength: request.title.length, titleHash: auditHash(request.title) } : {}),
      ...(request.tabId ? { tabId: request.tabId } : {}),
      ...(request.active ? { active: true } : {}),
      ...(request.limit !== undefined ? { limit: request.limit } : {}),
    };
  }
  if (request.keys) return { keys: request.keys.join("+") };
  if (request.tool === "uia") {
    return {
      ...(request.name ? { name: request.name } : {}),
      ...(request.automationId ? { automationId: request.automationId } : {}),
      ...(request.controlType ? { controlType: request.controlType } : {}),
      ...(request.value !== undefined ? { length: request.value.length } : {}),
    };
  }
  if (request.tool === "mouse") {
    return {
      ...(request.x !== undefined ? { x: request.x } : {}),
      ...(request.y !== undefined ? { y: request.y } : {}),
      ...(request.toX !== undefined ? { toX: request.toX } : {}),
      ...(request.toY !== undefined ? { toY: request.toY } : {}),
      ...(request.delta !== undefined ? { delta: request.delta } : {}),
      ...(request.button ? { button: request.button } : {}),
    };
  }
  if (request.target) return { target: request.target };
  if (request.url) return { host: new URL(request.url).hostname };
  if (request.level !== undefined) return { level: request.level };
  if (request.path) return { path: safePathLabel(request.path) };
  return {};
}

function safePathLabel(value) {
  const normalized = String(value).replace(/[\\/]+$/u, "");
  return path.basename(normalized) || "root";
}

function auditHash(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex").slice(0, 12);
}

function quoteAuditValue(value) {
  const text = String(value).replace(/[\r\n\t]/gu, " ").slice(0, 160);
  return /\s/u.test(text) ? JSON.stringify(text) : text;
}
