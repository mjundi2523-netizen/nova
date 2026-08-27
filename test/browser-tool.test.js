import assert from "node:assert/strict";
import test from "node:test";

import { BrowserTool, matchTabs } from "../src/tools/browser.js";

function tab(id, title, url, active = false) {
  return { id: String(id), title, url, active };
}

class FakeBrowserBridge {
  constructor(tabs) {
    this.tabs = tabs.map((item) => ({ ...item }));
    this.calls = [];
  }

  snapshot() {
    return { connected: true, browserFamily: "chrome", pendingCommands: 0, updatedAt: "now" };
  }

  async request(action, payload = {}) {
    this.calls.push({ action, payload });
    if (action === "list_tabs") return { tabs: this.tabs.map((item) => ({ ...item })) };
    if (action === "close_tabs") {
      const ids = new Set(payload.tabIds.map(String));
      this.tabs = this.tabs.filter((item) => !ids.has(item.id));
      return { closedIds: [...ids] };
    }
    if (action === "activate_tab") {
      this.tabs = this.tabs.map((item) => ({ ...item, active: item.id === String(payload.tabId) }));
      return { tabId: String(payload.tabId) };
    }
    throw new Error(`Unexpected fake browser command: ${action}`);
  }
}

test("browser matcher deterministically selects hostname, title, URL, id, and active tab", () => {
  const tabs = [
    tab(1, "YouTube", "https://www.youtube.com/watch?v=1"),
    tab(2, "Inbox - Gmail", "https://mail.google.com/mail/u/0/", true),
  ];
  assert.deepEqual(matchTabs(tabs, { hostname: "youtube.com" }).map((item) => item.id), ["1"]);
  assert.deepEqual(matchTabs(tabs, { title: "gmail", match: "contains" }).map((item) => item.id), ["2"]);
  assert.deepEqual(matchTabs(tabs, { url: "https://mail.google.com/", match: "origin" }).map((item) => item.id), ["2"]);
  assert.deepEqual(matchTabs(tabs, { tabId: "1" }).map((item) => item.id), ["1"]);
  assert.deepEqual(matchTabs(tabs, { active: true }).map((item) => item.id), ["2"]);
});

test("exact three-YouTube-tab regression uses one close command and preserves Nova", async () => {
  const bridge = new FakeBrowserBridge([
    tab(1, "YouTube 1", "https://www.youtube.com/watch?v=1"),
    tab(2, "YouTube 2", "https://youtube.com/watch?v=2"),
    tab(3, "Nova · Local coding companion", "http://127.0.0.1:4310/", true),
    tab(4, "YouTube 3", "https://m.youtube.com/watch?v=3"),
    tab(5, "GitHub", "https://github.com/"),
  ]);
  const tool = new BrowserTool({
    bridge,
    protectedOrigins: ["http://127.0.0.1:4310", "http://localhost:4310"],
  });
  const result = await tool.execute("close_tabs", {
    tool: "browser",
    action: "close_tabs",
    hostname: "youtube.com",
    limit: 3,
    permission: "safe",
  });
  assert.equal(result.closed, 3);
  assert.equal(result.remaining, 0);
  assert.equal(result.protectedPresent, true);
  assert.deepEqual(bridge.tabs.map((item) => item.id), ["3", "5"]);
  assert.equal(bridge.calls.filter((call) => call.action === "close_tabs").length, 1);
  assert.deepEqual(
    bridge.calls.find((call) => call.action === "close_tabs").payload.tabIds,
    ["1", "2", "4"],
  );
});

test("browser execution layer denies closing or navigating Nova's protected tab", async () => {
  const bridge = new FakeBrowserBridge([
    tab(7, "Nova · Local coding companion", "http://localhost:4310/", true),
  ]);
  const tool = new BrowserTool({
    bridge,
    protectedOrigins: ["http://127.0.0.1:4310", "http://localhost:4310"],
  });
  await assert.rejects(
    () => tool.execute("close_tab", {
      tool: "browser",
      action: "close_tab",
      active: true,
      permission: "safe",
    }),
    (error) => error.code === "protected_browser_origin",
  );
  await assert.rejects(
    () => tool.execute("back", {
      tool: "browser",
      action: "back",
      active: true,
      permission: "safe",
    }),
    (error) => error.code === "protected_browser_origin",
  );
  await assert.rejects(
    () => tool.protectDesktopAction({
      tool: "keyboard",
      action: "hotkey",
      keys: ["CTRL", "W"],
      permission: "safe",
    }),
    (error) => error.code === "protected_browser_origin",
  );
  assert.equal(bridge.calls.some((call) => call.action === "close_tabs"), false);
});
