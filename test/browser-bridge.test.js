import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { BrowserBridge } from "../src/browser/browser-bridge.js";

test("Browser Bridge authenticates a client and completes one bounded command", async () => {
  const bridge = new BrowserBridge({
    protectedOrigins: ["http://127.0.0.1:4310"],
    createId: () => "command-1",
    createToken: () => "safe-browser-token-1234567890",
  });
  const registration = bridge.register({
    clientId: "nova-browser-client-1",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  const waiting = bridge.next({
    clientId: "nova-browser-client-1",
    token: registration.token,
  });
  const resultPromise = bridge.request("list_tabs");
  const command = await waiting;
  assert.equal(command.action, "list_tabs");
  assert.deepEqual(command.protectedOrigins, ["http://127.0.0.1:4310"]);
  bridge.complete({
    clientId: "nova-browser-client-1",
    token: registration.token,
    commandId: command.id,
    ok: true,
    result: { tabs: [] },
  });
  assert.deepEqual(await resultPromise, { tabs: [] });
});

test("Browser Bridge rejects unauthenticated and arbitrary commands", async () => {
  const bridge = new BrowserBridge({ createToken: () => "safe-browser-token-1234567890" });
  bridge.register({
    clientId: "nova-browser-client-1",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  await assert.rejects(
    () => bridge.next({ clientId: "nova-browser-client-1", token: "wrong-token-1234567890" }),
    (error) => error.code === "browser_bridge_unauthorized",
  );
  await assert.rejects(
    () => bridge.request("run_javascript", { code: "dangerous()" }),
    (error) => error.code === "browser_bridge_action_unsupported",
  );
});

test("Browser Bridge prioritizes the stable page client and reconnects idempotently", async () => {
  let tokenNumber = 0;
  const bridge = new BrowserBridge({
    createId: () => "page-command-1",
    createToken: () => `safe-browser-token-123456789${tokenNumber += 1}`,
  });
  bridge.register({
    clientId: "nova-legacy-client-1",
    clientKind: "legacy",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  const firstRegistration = bridge.register({
    clientId: "nova-browser-page-1",
    clientKind: "page",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  const resultPromise = bridge.request("list_tabs");
  const command = await bridge.next({
    clientId: "nova-browser-page-1",
    token: firstRegistration.token,
  });
  const secondRegistration = bridge.register({
    clientId: "nova-browser-page-1",
    clientKind: "page",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  assert.equal(secondRegistration.token, firstRegistration.token);
  assert.equal(bridge.snapshot().transport, "page");
  bridge.complete({
    clientId: "nova-browser-page-1",
    token: firstRegistration.token,
    commandId: command.id,
    ok: true,
    result: { tabs: [] },
  });
  assert.deepEqual(await resultPromise, { tabs: [] });
});

test("Browser Bridge routes commands to a ready poller instead of a newer idle client", async () => {
  let now = 1_000;
  const bridge = new BrowserBridge({
    now: () => now,
    createId: () => "ready-command-1",
    createToken: () => `safe-browser-token-${now}`,
  });
  const ready = bridge.register({
    clientId: "nova-browser-ready-1",
    clientKind: "page",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  const waiting = bridge.next({
    clientId: "nova-browser-ready-1",
    token: ready.token,
  });
  now = 1_100;
  bridge.register({
    clientId: "nova-browser-idle-2",
    clientKind: "page",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  assert.equal(bridge.snapshot().clientCount, 2);
  assert.equal(bridge.snapshot().readyClients, 1);

  const resultPromise = bridge.request("list_tabs");
  const command = await waiting;
  assert.equal(command.action, "list_tabs");
  bridge.complete({
    clientId: "nova-browser-ready-1",
    token: ready.token,
    commandId: command.id,
    ok: true,
    result: { tabs: [] },
  });
  assert.deepEqual(await resultPromise, { tabs: [] });
});

test("Browser Bridge diagnostics expose only bounded redacted connection metadata", () => {
  const bridge = new BrowserBridge({ now: () => 1_000 });
  bridge.recordDiagnostic({
    clientId: "nova-browser-page-safe-1",
    stage: "next<script>",
    name: "TypeError<script>",
    message: "Failed Bearer super-secret-token api_key=also-secret\nretry",
  });
  assert.deepEqual(bridge.snapshot().lastDiagnostic, {
    clientIdLength: 24,
    stage: "nextscript",
    name: "TypeErrorscript",
    message: "Failed Bearer [redacted] api_key=[redacted] retry",
    at: "1970-01-01T00:00:01.000Z",
  });
});

test("Browser Bridge removes a long-poll waiter as soon as its HTTP client disconnects", async () => {
  const bridge = new BrowserBridge({ createToken: () => "safe-browser-token-1234567890" });
  const registration = bridge.register({
    clientId: "nova-browser-aborted-1",
    clientKind: "page",
    browserFamily: "chrome",
    protocolVersion: 1,
  });
  const controller = new AbortController();
  const waiting = bridge.next({
    clientId: "nova-browser-aborted-1",
    token: registration.token,
  }, { signal: controller.signal });
  assert.equal(bridge.snapshot().readyClients, 1);
  controller.abort();
  assert.equal(await waiting, null);
  assert.equal(bridge.snapshot().readyClients, 0);
});

test("browser extension relay is limited to Nova pages and the UI owns localhost polling", async () => {
  const manifest = JSON.parse(await readFile(
    new URL("../extensions/nova-browser/manifest.json", import.meta.url),
    "utf8",
  ));
  const pageClient = await readFile(
    new URL("../extensions/nova-browser/bridge-client.js", import.meta.url),
    "utf8",
  );
  const uiClient = await readFile(
    new URL("../public/browser-bridge-client.js", import.meta.url),
    "utf8",
  );
  const serviceWorker = await readFile(
    new URL("../extensions/nova-browser/service-worker.js", import.meta.url),
    "utf8",
  );

  assert.deepEqual(manifest.content_scripts, [{
    matches: ["http://127.0.0.1:4310/*", "http://localhost:4310/*"],
    js: ["bridge-client.js"],
    run_at: "document_start",
  }]);
  assert.match(pageClient, /chrome\.runtime\.sendMessage/u);
  assert.match(pageClient, /function hasRuntime/u);
  assert.match(pageClient, /RELAY_VERSION/u);
  assert.doesNotMatch(pageClient, /api\/browser-bridge/u);
  assert.match(uiClient, /api\/browser-bridge\/next/u);
  assert.match(uiClient, /source: PAGE_SOURCE/u);
  assert.match(serviceWorker, /chrome\.runtime\.onMessage/u);
  assert.match(serviceWorker, /ALLOWED_CONTROL_ORIGINS/u);
  assert.doesNotMatch(manifest.permissions.join(" "), /debugger|scripting/u);
});
