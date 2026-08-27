import { ApplicationsTool } from "./applications.js";
import { DesktopAuditLog } from "./audit-log.js";
import { BrowserTool } from "./browser.js";
import { ClipboardTool } from "./clipboard.js";
import { FilesystemTool } from "./filesystem.js";
import { parseDesktopIntent, isConfirmationCancellation, normalizeConfirmation } from "./intent.js";
import { KeyboardTool, WindowsInput } from "./keyboard.js";
import { MediaTool } from "./media.js";
import { MouseTool } from "./mouse.js";
import { ProcessTool } from "./process.js";
import { DesktopToolError, DesktopToolRouter } from "./router.js";
import { ScreenTool } from "./screen.js";
import { TerminalTool } from "./terminal.js";
import { SystemTool } from "./system.js";
import { UiAutomationTool } from "./ui-automation.js";
import { WindowsTool } from "./windows.js";

export class DesktopControl {
  constructor({
    router,
    activeProjectPath,
    websites = {},
    applicationAliases = ["notepad", "chrome", "vscode", "calculator"],
    applicationResolver = null,
    tools = {},
  }) {
    this.router = router;
    this.activeProjectPath = activeProjectPath;
    this.websites = websites;
    this.applicationAliases = applicationAliases;
    this.applicationResolver = applicationResolver;
    this.tools = tools;
  }

  snapshot() {
    return {
      ...this.router.snapshot(),
      browser: this.tools.browser?.snapshot?.() || null,
    };
  }

  async handleInput(input, session) {
    const requestStartedAt = performance.now();
    const pendingResult = await this.handlePendingConfirmation(input, session);
    if (pendingResult) return pendingResult;

    let desktopRequest = parseDesktopIntent(input, {
      activeProjectPath: this.activeProjectPath,
      websites: this.websites,
      applicationAliases: this.applicationAliases,
    });
    if (!desktopRequest && this.applicationResolver) {
      desktopRequest = await this.applicationResolver.matchNaturalInput(input, {
        activeProjectPath: this.activeProjectPath,
      });
    }
    if (!desktopRequest) return null;

    return this.handleRequest(desktopRequest, session, {
      input,
      timing: {
        requestStartedAt,
        intentMs: roundDuration(performance.now() - requestStartedAt),
      },
    });
  }

  async handleRequest(desktopRequest, session, {
    recordUser = true,
    input = null,
    agentMetadata = null,
    timing = null,
  } = {}) {
    if (recordUser) session.record("user", input || "Desktop action");
    session.setResolvedInteractionMode("work");
    session.setState(
      "DESKTOP_WORKING",
      desktopRequest.tool === "browser" ? "Executing browser action" : "Desktop tool is running",
    );
    try {
      const execution = await this.router.execute(desktopRequest, {
        explicitIntent: true,
        explicitProtectedIntent: explicitlyTargetsNova(input),
        intentMs: timing?.intentMs ?? agentMetadata?.durationMs ?? 0,
      });
      if (execution.status === "confirmation-required") {
        session.setPendingDesktopConfirmation({
          request: execution.request,
          phrase: execution.confirmationPhrase,
        });
        session.setState("WAITING_FOR_USER", "Waiting for desktop action confirmation");
        return this.response(
          session,
          `Ini destructive. Gue belum jalanin apa pun. Kalau lu yakin, bilang persis: “${execution.confirmationPhrase}”.`,
          execution,
        );
      }
      session.clearPendingDesktopConfirmation();
      session.setState("IDLE", "Ready");
      return this.response(session, successReply(execution), execution, { agentMetadata, timing });
    } catch (error) {
      session.setState("IDLE", "Ready");
      return this.response(session, failureReply(error, desktopRequest), {
        ok: false,
        status: "failed",
        request: desktopRequest,
        error: { code: error.code || "execution_error" },
      }, { agentMetadata, timing });
    }
  }

  async handlePendingConfirmation(input, session) {
    const pending = session.pendingDesktopConfirmation;
    if (!pending) return null;

    if (isConfirmationCancellation(input)) {
      session.record("user", input);
      session.clearPendingDesktopConfirmation();
      session.setState("IDLE", "Ready");
      return this.response(session, "Oke, gue batalin. Nggak ada yang dijalankan.", {
        ok: false,
        status: "cancelled",
        request: pending.request,
      });
    }

    if (normalizeConfirmation(input) !== pending.phrase) {
      if (/^(?:iya|ya|yes|yakin|lanjut)$/iu.test(normalizeConfirmation(input))) {
        session.record("user", input);
        session.setState("WAITING_FOR_USER", "Waiting for strong confirmation");
        return this.response(
          session,
          `Gue butuh konfirmasi yang spesifik. Bilang persis: “${pending.phrase}”.`,
          { ok: false, status: "confirmation-required", request: pending.request },
        );
      }
      session.clearPendingDesktopConfirmation();
      return null;
    }

    session.record("user", input);
    session.setResolvedInteractionMode("work");
    session.setState("DESKTOP_WORKING", "Confirmed desktop action is running");
    session.clearPendingDesktopConfirmation();
    try {
      const execution = await this.router.execute(pending.request, {
        confirmed: true,
        explicitIntent: true,
      });
      session.setState("IDLE", "Ready");
      return this.response(session, successReply(execution), execution);
    } catch (error) {
      session.setState("IDLE", "Ready");
      return this.response(session, failureReply(error, pending.request), {
        ok: false,
        status: "failed",
        request: pending.request,
        error: { code: error.code || "execution_error" },
      });
    }
  }

  response(session, reply, execution, { agentMetadata = null, timing = null } = {}) {
    const performanceMetadata = desktopPerformance(execution, agentMetadata, timing);
    const metadata = {
      action: "invoke-desktop",
      interaction: {
        mode: session.interactionMode,
        resolvedMode: "work",
      },
      desktop: {
        status: execution.status,
        request: safeRequestMetadata(execution.request),
        error: execution.error || null,
        performance: performanceMetadata,
      },
      nova: null,
      desktopAgent: agentMetadata,
      coder: null,
    };
    session.record("nova", reply, metadata, reply);
    return {
      mode: "work",
      interactionMode: session.interactionMode,
      displayContent: { type: "desktop-result", text: reply },
      spokenText: reply,
      shouldSpeak: true,
      canonicalResponse: { type: "text", text: reply },
      reply,
      action: "invoke-desktop",
      codingResult: null,
      desktopResult: {
        ok: execution.ok,
        status: execution.status,
        request: safeRequestMetadata(execution.request),
        performance: performanceMetadata,
      },
      session: session.snapshot(),
    };
  }
}

export function createDesktopControl(config, options = {}) {
  const projectPath = config.projects[config.activeProject];
  const filesystem = options.filesystem || new FilesystemTool({
    aliases: config.desktop.folders,
    projectPath,
  });
  const input = options.input || new WindowsInput();
  const applications = options.applications || new ApplicationsTool({
    aliases: config.desktop.applications,
  });
  const screen = options.screen || new ScreenTool(config.computer?.screenshots || {});
  const browser = options.browser || options.adapters?.browser || new BrowserTool({
    bridge: options.browserBridge || null,
    protectedOrigins: config.desktop.protectedBrowserOrigins,
  });
  const adapters = options.adapters || {
    applications,
    browser,
    keyboard: new KeyboardTool({ input }),
    clipboard: new ClipboardTool(),
    windows: new WindowsTool(),
    filesystem,
    terminal: new TerminalTool({ filesystem }),
    media: new MediaTool({ input }),
    system: new SystemTool(),
    screen,
    mouse: new MouseTool(),
    uia: new UiAutomationTool(),
    process: new ProcessTool(),
  };
  const auditLog = options.auditLog || new DesktopAuditLog({
    filePath: config.desktop.auditLogPath,
  });
  const router = options.router || new DesktopToolRouter({
    adapters,
    auditLog,
    executionGuard: typeof browser.protectDesktopAction === "function"
      ? (request, context) => browser.protectDesktopAction(request, context)
      : null,
  });
  return new DesktopControl({
    router,
    activeProjectPath: projectPath,
    websites: config.desktop.websites,
    applicationAliases: [
      "notepad",
      "chrome",
      "vscode",
      "calculator",
      ...Object.keys(config.desktop.applications),
    ],
    applicationResolver: options.applicationResolver ||
      (options.adapters ? null : applications),
    tools: adapters,
  });
}

function successReply(execution) {
  const { request, result } = execution;
  if (request.tool === "applications") return `Oke, gue buka ${friendlyTarget(request.target)}.`;
  if (request.tool === "browser") return browserSuccessReply(request, result);
  if (request.tool === "keyboard" && request.action === "type_text") return "Udah gue ketik.";
  if (request.tool === "keyboard") return "Oke.";
  if (request.tool === "clipboard" && request.action === "read_clipboard") {
    return result.text
      ? `Isi clipboard lu:\n\n${result.text}`
      : "Clipboard lu kosong.";
  }
  if (request.tool === "clipboard") return "Udah gue taruh di clipboard.";
  if (request.tool === "windows") return "Oke, window-nya udah gue atur.";
  if (request.tool === "media" && request.action === "set_volume") {
    return `Oke, volume Windows gue set ke ${request.level} persen.`;
  }
  if (request.tool === "media") return "Oke.";
  if (request.tool === "filesystem" && request.action === "exists") {
    return result.exists
      ? `Ada. Itu ${result.type === "folder" ? "folder" : "file"}.`
      : "Nggak ada di path itu.";
  }
  if (request.tool === "filesystem" && request.action === "list_folder") {
    if (result.entries.length === 0) return "Folder-nya kosong.";
    const names = result.entries.slice(0, 20).map((item) => item.name).join(", ");
    return `Isinya: ${names}${result.truncated || result.entries.length > 20 ? ", dan lainnya." : "."}`;
  }
  if (request.tool === "filesystem") return "Oke, gue buka.";
  if (request.tool === "terminal") return "Oke, terminal-nya gue buka.";
  if (request.tool === "system" && request.action === "shutdown") return "Oke, PC sedang dimatikan.";
  if (request.tool === "system" && request.action === "restart") return "Oke, PC sedang direstart.";
  return "Oke, udah.";
}

function failureReply(error, request) {
  if (!(error instanceof DesktopToolError) && !error?.code) {
    return "Gue belum bisa menjalankan aksi desktop itu. Nggak ada aksi lain yang gue coba.";
  }
  if (["application_not_configured", "application_not_found"].includes(error.code)) {
    return `Gue nggak nemu aplikasi “${friendlyTarget(request.target)}”. Cek alias aplikasinya di config Nova, ya.`;
  }
  if (error.code === "window_not_found") return "Gue nggak nemu window itu.";
  if (error.code === "window_focus_denied") return "Windows belum ngasih izin buat memindahkan fokus ke window itu.";
  if (error.code === "path_not_found") return "Path itu nggak ketemu.";
  if (error.code === "browser_bridge_unavailable") {
    return "Nova Browser Bridge belum terhubung ke Chrome. Load extension lokal di folder extensions/nova-browser, lalu coba lagi.";
  }
  if (error.code === "protected_browser_origin") {
    return "Gue nggak menjalankan aksi itu karena tab kontrol Nova dilindungi.";
  }
  if (error.code === "browser_tab_not_found") return "Gue nggak nemu tab browser yang cocok.";
  if (error.code === "browser_verification_failed") {
    return "Aksi browser berhenti karena hasilnya nggak bisa diverifikasi dengan aman.";
  }
  if (error.code === "action_unavailable" && request.permission === "destructive") {
    return "Gue tetap nggak hapus apa pun. Operasi delete memang sengaja belum tersedia di Desktop Control.";
  }
  return `Gue belum bisa menjalankan aksi desktop itu: ${error.message}`;
}

function safeRequestMetadata(request) {
  const safe = {
    tool: request.tool,
    action: request.action,
    permission: request.permission,
  };
  if (request.target) safe.target = request.target;
  if (request.keys) safe.keys = [...request.keys];
  if (request.level !== undefined) safe.level = request.level;
  if (request.url) safe.host = friendlyHost(request.url);
  if (request.hostname) safe.hostname = request.hostname;
  if (request.title) safe.titleLength = request.title.length;
  if (request.tabId) safe.tabId = request.tabId;
  if (request.active) safe.active = true;
  if (request.limit) safe.limit = request.limit;
  if (request.path) safe.path = request.path;
  if (request.text !== undefined) safe.length = request.text.length;
  return safe;
}

function friendlyTarget(value) {
  const normalized = String(value || "");
  return { vscode: "VS Code", chrome: "Chrome", notepad: "Notepad" }[normalized.toLowerCase()] ||
    normalized.replace(/(^|[-_\s]+)([a-z])/gu, (match, spacing, letter) =>
      `${spacing ? " " : ""}${letter.toUpperCase()}`,
    );
}

function friendlyHost(value) {
  return new URL(value).hostname.replace(/^www\./u, "");
}

function browserSuccessReply(request, result) {
  if (request.action === "open_url") return `Oke, gue buka ${friendlyHost(request.url)}.`;
  if (request.action === "list_tabs") return `Ada ${result.count} tab yang terbuka.`;
  if (request.action === "get_active_tab") {
    return result.tab ? `Tab yang aktif: ${result.tab.title || friendlyHost(result.tab.url)}.` : "Nggak ada tab browser yang aktif.";
  }
  if (request.action === "find_tabs") {
    return `Ada ${result.count} tab ${friendlyBrowserTarget(request)} yang terbuka.`;
  }
  if (request.action === "activate_tab") return `Oke, gue pindah ke tab ${friendlyBrowserTarget(request)}.`;
  if (request.action === "close_tab" || request.action === "close_tabs") {
    return `Udah. ${spokenCount(result.closed)} tab ${friendlyBrowserTarget(request)} gue tutup.`;
  }
  if (request.action === "reload") return "Oke, tab-nya sudah gue reload.";
  if (request.action === "back") return "Oke, tab-nya sudah kembali satu halaman.";
  if (request.action === "forward") return "Oke, tab-nya sudah maju satu halaman.";
  return "Oke, aksi browser-nya selesai.";
}

function friendlyBrowserTarget(request) {
  if (request.hostname) return request.hostname.replace(/^www\./u, "");
  if (request.title) return request.title;
  if (request.url) return friendlyHost(request.url);
  return request.active ? "aktif" : "browser";
}

function spokenCount(value) {
  return ["Nol", "Satu", "Dua", "Tiga", "Empat", "Lima", "Enam", "Tujuh", "Delapan", "Sembilan", "Sepuluh"][value] || String(value);
}

function explicitlyTargetsNova(value) {
  return /(?:tutup|tutupin|close|stop|hentikan)[^\r\n]{0,40}(?:nova|localhost(?::4310)?|127\.0\.0\.1(?::4310)?)/iu.test(String(value || ""));
}

function desktopPerformance(execution, agentMetadata, timing) {
  const intentMs = roundDuration(timing?.intentMs ?? agentMetadata?.durationMs ?? 0);
  const toolMs = roundDuration(execution.timings?.toolMs ?? 0);
  const verificationMs = roundDuration(execution.timings?.verificationMs ?? 0);
  const measuredTotal = timing?.requestStartedAt === undefined
    ? intentMs + toolMs
    : performance.now() - timing.requestStartedAt;
  return {
    kind: execution.request?.tool === "browser" ? "browser-direct" : "desktop-direct",
    intentMs,
    toolMs,
    verificationMs,
    totalMs: roundDuration(measuredTotal),
  };
}

function roundDuration(value) {
  return Math.max(0, Math.round(Number(value || 0) * 100) / 100);
}
import { performance } from "node:perf_hooks";
