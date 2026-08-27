import { performance } from "node:perf_hooks";

import { DesktopToolError } from "./router.js";
import { launchDetached } from "./windows-native.js";

const TAB_ACTIONS = new Set([
  "list_tabs",
  "get_active_tab",
  "find_tabs",
  "activate_tab",
  "close_tab",
  "close_tabs",
  "reload",
  "back",
  "forward",
]);

export class BrowserTool {
  constructor({
    bridge = null,
    launch = launchDetached,
    protectedOrigins = [],
    now = () => performance.now(),
  } = {}) {
    this.bridge = bridge;
    this.launch = launch;
    this.protectedOrigins = new Set(protectedOrigins.map(normalizeOrigin));
    this.now = now;
    this.lastTiming = null;
  }

  snapshot() {
    return {
      ...(this.bridge?.snapshot() || { connected: false, browserFamily: null, pendingCommands: 0, updatedAt: null }),
      lastTiming: this.lastTiming ? { ...this.lastTiming } : null,
    };
  }

  async execute(action, request, context = {}) {
    const startedAt = this.now();
    let result;
    if (action === "open_url") result = await this.openUrl(request.url);
    else if (TAB_ACTIONS.has(action)) result = await this.executeTabAction(action, request, context);
    else throw new DesktopToolError(`Unsupported browser action: ${action}`);
    this.lastTiming = {
      action,
      toolMs: roundedMs(this.now() - startedAt),
      verificationMs: result.timings?.verificationMs ?? 0,
      updatedAt: new Date().toISOString(),
    };
    return result;
  }

  async protectDesktopAction(request, context = {}) {
    if (context.explicitProtectedIntent || !this.bridge?.snapshot().connected) return;
    const closesCurrentSurface = request.tool === "keyboard"
      && request.action === "hotkey"
      && ["CTRL+W", "ALT+F4"].includes((request.keys || []).join("+"));
    const closesWindow = request.tool === "windows" && request.action === "close";
    if (!closesCurrentSurface && !closesWindow) return;

    const tabs = await this.listTabs();
    const protectedTabs = tabs.filter((tab) => this.isProtected(tab));
    if (protectedTabs.length === 0) return;
    const target = String(request.target || "").toLowerCase();
    const closesBrowserWindow = closesWindow && /(?:chrome|brave|edge|browser)/u.test(target);
    const activeProtected = protectedTabs.some((tab) => tab.active);
    if (activeProtected || closesBrowserWindow || /(?:nova|localhost|127\.0\.0\.1)/u.test(target)) {
      throw new DesktopToolError(
        "Nova refused to close its protected browser control surface.",
        { code: "protected_browser_origin", statusCode: 409 },
      );
    }
  }

  async openUrl(url) {
    if (this.bridge?.snapshot().connected) {
      const before = await this.listTabs();
      const created = await this.bridge.request("create_tab", { url });
      const verificationStartedAt = this.now();
      const after = await this.listTabs();
      const tab = after.find((candidate) => candidate.id === String(created?.tab?.id || ""))
        || after.find((candidate) => candidate.url === new URL(url).href && !before.some((old) => old.id === candidate.id));
      if (!tab) throw verificationError("Chrome did not expose the newly opened tab.");
      return {
        url,
        tab,
        transport: "extension",
        verified: true,
        timings: { verificationMs: roundedMs(this.now() - verificationStartedAt) },
      };
    }
    const launched = await this.launch("rundll32.exe", ["url.dll,FileProtocolHandler", url]);
    return {
      url,
      pid: launched.pid ?? null,
      transport: "windows-url-handler",
      verified: false,
      timings: { verificationMs: 0 },
    };
  }

  async executeTabAction(action, request, context) {
    this.requireBridge();
    if (action === "list_tabs") {
      const tabs = await this.listTabs();
      return { tabs, count: tabs.length, verified: true, timings: { verificationMs: 0 } };
    }
    if (action === "get_active_tab") {
      const tabs = await this.listTabs();
      const tab = tabs.find((candidate) => candidate.active) || null;
      return { tab, verified: true, timings: { verificationMs: 0 } };
    }
    if (action === "find_tabs") {
      const tabs = await this.listTabs();
      const matches = matchTabs(tabs, request);
      return { tabs: matches, count: matches.length, verified: true, timings: { verificationMs: 0 } };
    }

    const before = await this.listTabs();
    const matches = matchTabs(before, request);
    if (matches.length === 0) {
      throw new DesktopToolError("No matching browser tab was found.", {
        code: "browser_tab_not_found",
        statusCode: 404,
      });
    }
    if (["activate_tab", "reload", "back", "forward"].includes(action)) {
      const target = selectOne(matches);
      this.assertAllowed(target, action, context);
      const command = {
        activate_tab: "activate_tab",
        reload: "reload_tab",
        back: "back_tab",
        forward: "forward_tab",
      }[action];
      await this.bridge.request(command, {
        tabId: target.id,
        allowProtected: context.explicitProtectedIntent === true,
      });
      const verificationStartedAt = this.now();
      const after = await this.listTabs();
      const current = after.find((tab) => tab.id === target.id) || null;
      const verified = action === "activate_tab" ? current?.active === true : Boolean(current);
      if (!verified) throw verificationError(`Chrome did not verify browser.${action}.`);
      return {
        tab: current,
        verified: true,
        timings: { verificationMs: roundedMs(this.now() - verificationStartedAt) },
      };
    }

    const requested = action === "close_tab"
      ? [selectOne(matches)]
      : matches.slice(0, request.limit ?? matches.length);
    const protectedMatches = requested.filter((tab) => this.isProtected(tab));
    if (protectedMatches.length > 0 && context.explicitProtectedIntent !== true) {
      throw new DesktopToolError(
        "Nova refused to close its protected browser control tab.",
        { code: "protected_browser_origin", statusCode: 409 },
      );
    }
    await this.bridge.request("close_tabs", {
      tabIds: requested.map((tab) => tab.id),
      allowProtected: context.explicitProtectedIntent === true,
    });
    const verificationStartedAt = this.now();
    const after = await this.listTabs();
    const remainingIds = new Set(after.map((tab) => tab.id));
    const closed = requested.filter((tab) => !remainingIds.has(tab.id));
    const protectedBefore = before.filter((tab) => this.isProtected(tab));
    const protectedPresent = protectedBefore.every((tab) =>
      context.explicitProtectedIntent === true || remainingIds.has(tab.id));
    if (closed.length !== requested.length || !protectedPresent) {
      throw verificationError("Chrome tab closure could not be verified safely.");
    }
    return {
      closed: closed.length,
      closedTabs: closed,
      matched: matches.length,
      remaining: matchTabs(after, request).length,
      protectedPresent,
      verified: true,
      timings: { verificationMs: roundedMs(this.now() - verificationStartedAt) },
    };
  }

  async listTabs() {
    this.requireBridge();
    const result = await this.bridge.request("list_tabs");
    if (!Array.isArray(result?.tabs)) {
      throw new DesktopToolError("Chrome returned invalid tab metadata.", {
        code: "browser_bridge_invalid_result",
        statusCode: 502,
      });
    }
    return result.tabs.slice(0, 500).map(normalizeTab);
  }

  requireBridge() {
    if (this.bridge?.snapshot().connected) return;
    throw new DesktopToolError(
      "Nova Browser Bridge is not connected. Load the local Nova extension in Chrome first.",
      { code: "browser_bridge_unavailable", statusCode: 503 },
    );
  }

  assertAllowed(tab, action, context) {
    if (!this.isProtected(tab) || context.explicitProtectedIntent === true) return;
    if (["back", "forward"].includes(action)) {
      throw new DesktopToolError(
        "Nova refused to navigate its protected browser control tab.",
        { code: "protected_browser_origin", statusCode: 409 },
      );
    }
  }

  isProtected(tab) {
    try {
      return this.protectedOrigins.has(new URL(tab.url).origin);
    } catch {
      return false;
    }
  }
}

export function matchTabs(tabs, selector) {
  const expectedHost = selector.hostname ? normalizeHostname(selector.hostname) : null;
  const expectedUrl = selector.url ? new URL(selector.url) : null;
  const title = selector.title?.toLocaleLowerCase("id-ID") || null;
  const match = selector.match || "contains";
  return tabs.filter((tab) => {
    if (selector.active === true && !tab.active) return false;
    if (selector.tabId && tab.id !== String(selector.tabId)) return false;
    if (expectedHost) {
      let host;
      try { host = normalizeHostname(new URL(tab.url).hostname); } catch { return false; }
      if (host !== expectedHost && !host.endsWith(`.${expectedHost}`)) return false;
    }
    if (expectedUrl) {
      let candidate;
      try { candidate = new URL(tab.url); } catch { return false; }
      if (match === "origin" && candidate.origin !== expectedUrl.origin) return false;
      if (match === "exact" && candidate.href !== expectedUrl.href) return false;
      if (match === "contains" && !candidate.href.toLowerCase().includes(expectedUrl.href.toLowerCase())) return false;
    }
    if (title) {
      const candidate = tab.title.toLocaleLowerCase("id-ID");
      if (match === "exact" ? candidate !== title : !candidate.includes(title)) return false;
    }
    return true;
  });
}

function selectOne(tabs) {
  return tabs.find((tab) => tab.active) || tabs[0];
}

function normalizeTab(value) {
  if (!value || typeof value !== "object") throw verificationError("Chrome returned an invalid tab entry.");
  const id = String(value.id ?? "");
  if (!/^\d+$/u.test(id)) throw verificationError("Chrome returned an invalid tab id.");
  const url = String(value.url || "").slice(0, 4096);
  try { new URL(url); } catch { throw verificationError("Chrome returned an invalid tab URL."); }
  return {
    id,
    title: String(value.title || "").replace(/[\r\n\t]/gu, " ").slice(0, 500),
    url,
    active: value.active === true,
  };
}

function normalizeOrigin(value) {
  return new URL(value).origin;
}

function normalizeHostname(value) {
  return String(value || "").trim().toLowerCase().replace(/^www\./u, "").replace(/\.$/u, "");
}

function roundedMs(value) {
  return Math.max(0, Math.round(value * 100) / 100);
}

function verificationError(message) {
  return new DesktopToolError(message, {
    code: "browser_verification_failed",
    statusCode: 502,
  });
}
