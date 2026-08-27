import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DesktopAuditLog } from "../src/tools/audit-log.js";
import { DesktopToolRouter, validateDesktopRequest } from "../src/tools/router.js";

test("router validates tool, action, permission, parameters, and URL scheme", () => {
  assert.throws(() => validateDesktopRequest({
    tool: "keyboard",
    action: "type_text",
    text: "hello",
    permission: "destructive",
  }), /Permission mismatch/u);
  assert.throws(() => validateDesktopRequest({
    tool: "browser",
    action: "open_url",
    url: "file:///C:/secret.txt",
    permission: "safe",
  }), /HTTP and HTTPS/u);
  assert.throws(() => validateDesktopRequest({
    tool: "keyboard",
    action: "hotkey",
    keys: ["CTRL", "Q"],
    permission: "safe",
  }), /unsupported key/u);
  assert.throws(() => validateDesktopRequest({
    tool: "applications",
    action: "open",
    target: "notepad",
    command: "arbitrary shell string",
    permission: "safe",
  }), /Unsupported parameter/u);
  assert.throws(() => validateDesktopRequest({
    tool: "system",
    action: "shutdown",
    permission: "safe",
  }), /Permission mismatch/u);
  assert.deepEqual(validateDesktopRequest({
    tool: "media",
    action: "set_volume",
    level: 80,
    permission: "safe",
  }), {
    tool: "media",
    action: "set_volume",
    level: 80,
    permission: "safe",
  });
  assert.throws(() => validateDesktopRequest({
    tool: "media",
    action: "set_volume",
    level: 101,
    permission: "safe",
  }), /0 through 100/u);
  assert.deepEqual(validateDesktopRequest({
    tool: "browser",
    action: "close_tabs",
    hostname: "www.youtube.com",
    limit: 3,
    permission: "safe",
  }), {
    tool: "browser",
    action: "close_tabs",
    hostname: "youtube.com",
    limit: 3,
    permission: "safe",
  });
  assert.throws(() => validateDesktopRequest({
    tool: "browser",
    action: "close_tabs",
    permission: "safe",
  }), /require a hostname/u);
  assert.throws(() => validateDesktopRequest({
    tool: "browser",
    action: "close_tabs",
    hostname: "youtube.com",
    allowProtected: true,
    permission: "safe",
  }), /Unsupported parameter/u);
});

test("router executes only the validated adapter action and exposes compact status", async () => {
  const calls = [];
  const audit = [];
  const router = new DesktopToolRouter({
    adapters: {
      applications: {
        async execute(action, request) {
          calls.push({ action, request });
          return { pid: 42 };
        },
      },
    },
    auditLog: { async write(...args) { audit.push(args); } },
  });
  const result = await router.execute({
    tool: "applications",
    action: "open",
    target: "notepad",
    permission: "safe",
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.target, "notepad");
  assert.equal(router.snapshot().state, "ready");
  assert.equal(router.snapshot().lastAction, "Opened notepad");
  assert.equal(audit[0][1], "completed");
});

test("destructive actions stop at confirmation and remain unavailable after confirmation", async () => {
  let called = false;
  const router = new DesktopToolRouter({
    adapters: { filesystem: { async execute() { called = true; } } },
    auditLog: { async write() {} },
  });
  const request = {
    tool: "filesystem",
    action: "delete",
    path: "D:/project/demo",
    permission: "destructive",
  };

  const pending = await router.execute(request);
  assert.equal(pending.status, "confirmation-required");
  assert.equal(called, false);
  await assert.rejects(() => router.execute(request, { confirmed: true }), /intentionally unavailable/u);
  assert.equal(called, false);
});

test("audit log redacts typed and clipboard contents", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-desktop-audit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "actions.log");
  const log = new DesktopAuditLog({
    filePath,
    now: () => new Date("2026-08-21T15:15:35.000Z"),
  });
  const secret = "never-log-this-password";
  await log.write({
    tool: "keyboard",
    action: "type_text",
    text: secret,
    permission: "safe",
  });
  await log.write({
    tool: "clipboard",
    action: "set_clipboard",
    text: secret,
    permission: "safe",
  });

  const contents = await readFile(filePath, "utf8");
  assert.match(contents, /keyboard\.type_text length=23/u);
  assert.match(contents, /clipboard\.set_clipboard length=23/u);
  assert.doesNotMatch(contents, /never-log-this-password/u);
});

test("computer audit events never include screenshot paths or visual contents", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-computer-audit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "actions.log");
  const log = new DesktopAuditLog({ filePath });
  await log.writeComputer("step", {
    taskId: "task-1",
    step: 2,
    action: "mouse.click",
    outcome: "completed",
    screenshot: "D:/secret/screen.png",
    visibleText: "API_KEY=never-log",
  });
  const contents = await readFile(filePath, "utf8");
  assert.match(contents, /COMPUTER step/u);
  assert.doesNotMatch(contents, /screen\.png|API_KEY|never-log/u);
});

test("computer audit trace records only allowlisted context metadata", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-computer-trace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "actions.log");
  const log = new DesktopAuditLog({
    filePath,
    now: () => new Date("2026-08-21T15:15:35.123Z"),
  });
  await log.writeComputer("verification", {
    taskId: "task-1",
    step: 4,
    action: "keyboard.hotkey",
    outcome: "completed",
    keys: "CTRL+W",
    beforeProcess: "chrome",
    beforeSurface: "browser",
    beforeTitleHash: "abc123def456",
    afterProcess: "chrome",
    afterTitleHash: "def456abc123",
    windowChanged: true,
    screenshot: "D:/secret/screen.png",
    visibleText: "private browser tab contents",
  });
  const contents = await readFile(filePath, "utf8");
  assert.match(contents, /\[22:15:35\.123\] COMPUTER verification/u);
  assert.match(contents, /keys=CTRL\+W/u);
  assert.match(contents, /beforeProcess=chrome/u);
  assert.match(contents, /beforeSurface=browser/u);
  assert.match(contents, /windowChanged=true/u);
  assert.doesNotMatch(contents, /screen\.png|private browser tab contents/u);
});

test("browser audit keeps selectors and timings without writing tab titles", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-browser-audit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "actions.log");
  const log = new DesktopAuditLog({ filePath });
  await log.write({
    tool: "browser",
    action: "close_tab",
    title: "Private patient portal title",
    match: "contains",
    permission: "safe",
  }, "completed", {
    intentMs: 2,
    durationMs: 8,
    verificationMs: 3,
    totalMs: 10,
  });
  const contents = await readFile(filePath, "utf8");
  assert.match(contents, /browser\.close_tab titleLength=28 titleHash=[a-f0-9]{12}/u);
  assert.match(contents, /intentMs=2 durationMs=8 verificationMs=3 totalMs=10/u);
  assert.doesNotMatch(contents, /Private patient portal title/u);
});
