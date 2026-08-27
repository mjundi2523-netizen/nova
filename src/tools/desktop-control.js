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
    return this.router.snapshot();
  }

  async handleInput(input, session) {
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

    return this.handleRequest(desktopRequest, session, { input });
  }

  async handleRequest(desktopRequest, session, {
    recordUser = true,
    input = null,
    agentMetadata = null,
  } = {}) {
    if (recordUser) session.record("user", input || "Desktop action");
    session.setResolvedInteractionMode("work");
    session.setState("DESKTOP_WORKING", "Desktop tool is running");
    try {
      const execution = await this.router.execute(desktopRequest, { explicitIntent: true });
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
      return this.response(session, successReply(execution), execution, { agentMetadata });
    } catch (error) {
      session.setState("IDLE", "Ready");
      return this.response(session, failureReply(error, desktopRequest), {
        ok: false,
        status: "failed",
        request: desktopRequest,
        error: { code: error.code || "execution_error" },
      }, { agentMetadata });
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

  response(session, reply, execution, { agentMetadata = null } = {}) {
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
  const adapters = options.adapters || {
    applications,
    browser: new BrowserTool(),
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
  const router = options.router || new DesktopToolRouter({ adapters, auditLog });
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
  if (request.tool === "browser") return `Oke, gue buka ${friendlyHost(request.url)}.`;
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
