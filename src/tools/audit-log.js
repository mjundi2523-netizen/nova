import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export class DesktopAuditLog {
  constructor({ filePath, now = () => new Date() }) {
    this.filePath = path.resolve(filePath);
    this.now = now;
  }

  async write(request, outcome = "completed", extra = {}) {
    const timestamp = this.now().toLocaleTimeString("en-GB", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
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
}

export function safeAuditDetails(request) {
  if (request.tool === "keyboard" && request.action === "type_text") {
    return { length: request.text.length };
  }
  if (request.tool === "clipboard") {
    return request.text === undefined ? {} : { length: request.text.length };
  }
  if (request.keys) return { keys: request.keys.join("+") };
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

function quoteAuditValue(value) {
  const text = String(value).replace(/[\r\n\t]/gu, " ").slice(0, 160);
  return /\s/u.test(text) ? JSON.stringify(text) : text;
}
