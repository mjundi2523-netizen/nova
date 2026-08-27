import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import test from "node:test";

import { projectRoot } from "../src/config.js";
import { BrowserBridge } from "../src/browser/browser-bridge.js";
import { createNovaServer } from "../src/server.js";

test("localhost server exposes health, bootstrap, settings, and UI", async (t) => {
  const snapshot = {
    state: "IDLE",
    statusMessage: "Ready",
    activeProject: "demo",
    interaction: { mode: "auto", resolvedMode: "conversation" },
    settings: {
      nova: { model: "gpt-5.6-luna", reasoningEffort: "low", mode: "Default" },
      coder: { model: "gpt-5.6-sol", reasoningEffort: "medium", mode: "Default" },
    },
    pendingCoderOverride: null,
    conversation: [],
  };
  const session = {
    state: "IDLE",
    snapshot: () => snapshot,
    resetConversation() {},
  };
  const core = {
    async bootstrap() {
      return { models: [], session: snapshot };
    },
    async updateSettings() {
      return snapshot;
    },
    async handleInput() {
      return { reply: "Hi", session: snapshot };
    },
  };
  const interactionLayer = {
    async handleInput(body) { return core.handleInput(body); },
    updateMode(mode) {
      snapshot.interaction = {
        mode,
        resolvedMode: mode === "work" ? "work" : "conversation",
      };
      return snapshot;
    },
  };
  const server = createNovaServer({ core, interactionLayer, session });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${baseUrl}/api/health`).then((response) => response.json());
  assert.equal(health.status, "ok");

  const bootstrap = await fetch(`${baseUrl}/api/bootstrap`).then((response) => response.json());
  assert.equal(bootstrap.session.activeProject, "demo");

  const htmlResponse = await fetch(baseUrl);
  const html = await htmlResponse.text();
  assert.equal(htmlResponse.status, 200);
  assert.match(html, /Active project/u);
  assert.match(html, /id="talkButton"/u);
  assert.match(html, /id="coderModel"/u);
  assert.match(html, /id="interactionMode"/u);
  assert.match(html, /id="desktopStatus"/u);

  const modeSession = await fetch(`${baseUrl}/api/interaction-mode`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "work" }),
  }).then((response) => response.json());
  assert.equal(modeSession.interaction.mode, "work");

  const speechModule = await fetch(`${baseUrl}/speech.js`);
  assert.equal(speechModule.status, 200);
  assert.match(await speechModule.text(), /DEFAULT_SPEECH_SETTINGS/u);

  const ttsClientModule = await fetch(`${baseUrl}/tts-client.js`);
  assert.equal(ttsClientModule.status, 200);
  assert.match(await ttsClientModule.text(), /class TTSClient/u);

  const browserBridgeClient = await fetch(`${baseUrl}/browser-bridge-client.js`);
  assert.equal(browserBridgeClient.status, 200);
  assert.match(await browserBridgeClient.text(), /startBrowserBridgeClient/u);

  const ttsStatus = await fetch(`${baseUrl}/api/tts/status`).then((response) => response.json());
  assert.equal(ttsStatus.current.provider, "browser");

  const browserFallback = await fetch(`${baseUrl}/api/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Oke, gue cek dulu." }),
  });
  assert.equal(browserFallback.status, 204);
  assert.equal(browserFallback.headers.get("x-nova-tts-provider"), "browser");

  const csp = htmlResponse.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/u);

  const forbiddenStatus = await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port: server.address().port,
      path: "/api/state",
      headers: { Host: "192.168.1.10" },
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode));
    });
    request.once("error", reject);
    request.end();
  });
  assert.equal(forbiddenStatus, 403);
});

test("TTS endpoint returns cloud audio with safe provider metadata", async (t) => {
  const session = {
    state: "IDLE",
    snapshot: () => ({ state: "IDLE" }),
    resetConversation() {},
  };
  const core = {
    async bootstrap() { return { models: [], session: session.snapshot() }; },
  };
  const calls = [];
  const ttsRouter = {
    status() { return { current: { provider: "cartesia" }, providers: {} }; },
    async speak(text, options) {
      calls.push({ text, options });
      return {
        provider: "cartesia",
        status: "Primary",
        voiceId: "safe-voice-id",
        audio: Buffer.from([82, 73, 70, 70]),
        contentType: "audio/wav",
        quotaRemaining: 42,
      };
    },
  };
  const server = createNovaServer({ core, session, ttsRouter });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Ketemu.",
      preferredProvider: "auto",
      skipProviders: [],
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/wav");
  assert.equal(response.headers.get("x-nova-tts-provider"), "cartesia");
  assert.equal(response.headers.get("x-nova-tts-status"), "Primary");
  assert.equal(response.headers.get("x-nova-tts-voice"), "safe-voice-id");
  assert.equal(response.headers.get("x-nova-tts-quota-remaining"), "42");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([82, 73, 70, 70]));
  assert.equal(calls[0].text, "Ketemu.");
});

test("browser bridge stays local-control-only and carries bounded tab commands", async (t) => {
  const session = {
    state: "IDLE",
    snapshot: () => ({ state: "IDLE" }),
    resetConversation() {},
  };
  const core = { async bootstrap() { return { models: [], session: session.snapshot() }; } };
  const browserBridge = new BrowserBridge({
    protectedOrigins: ["http://127.0.0.1:4310"],
    createId: () => "command-1",
    createToken: () => "safe-browser-token-1234567890",
  });
  const server = createNovaServer({ core, session, browserBridge });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const invalid = await fetch(`${baseUrl}/api/browser-bridge/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
    body: JSON.stringify({ clientId: "nova-browser-client-1", browserFamily: "chrome", protocolVersion: 1 }),
  });
  assert.equal(invalid.status, 403);

  const origin = `chrome-extension://${"a".repeat(32)}`;
  const registrationResponse = await fetch(`${baseUrl}/api/browser-bridge/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ clientId: "nova-browser-client-1", browserFamily: "chrome", protocolVersion: 1 }),
  });
  assert.equal(registrationResponse.status, 200);
  assert.equal(registrationResponse.headers.get("access-control-allow-origin"), origin);
  const registration = await registrationResponse.json();
  const pending = browserBridge.request("list_tabs");
  const commandResponse = await fetch(`${baseUrl}/api/browser-bridge/next`, {
    headers: {
      Origin: origin,
      "X-Nova-Browser-Client": "nova-browser-client-1",
      Authorization: `Bearer ${registration.token}`,
    },
  });
  const command = await commandResponse.json();
  assert.equal(command.action, "list_tabs");
  const resultResponse = await fetch(`${baseUrl}/api/browser-bridge/result`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "X-Nova-Browser-Client": "nova-browser-client-1",
      Authorization: `Bearer ${registration.token}`,
    },
    body: JSON.stringify({ commandId: command.id, ok: true, result: { tabs: [] } }),
  });
  assert.equal(resultResponse.status, 200);
  assert.deepEqual(await pending, { tabs: [] });

  const sameOriginPending = browserBridge.request("list_tabs");
  const sameOriginNext = await fetch(`${baseUrl}/api/browser-bridge/next`, {
    headers: {
      "Sec-Fetch-Site": "same-origin",
      "X-Nova-Browser-Client": "nova-browser-client-1",
      Authorization: `Bearer ${registration.token}`,
    },
  });
  assert.equal(sameOriginNext.status, 200);
  const sameOriginCommand = await sameOriginNext.json();
  browserBridge.complete({
    clientId: "nova-browser-client-1",
    token: registration.token,
    commandId: sameOriginCommand.id,
    ok: true,
    result: { tabs: [] },
  });
  assert.deepEqual(await sameOriginPending, { tabs: [] });

  const pageClientResponse = await fetch(`${baseUrl}/api/browser-bridge/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ clientId: "nova-browser-page-2", browserFamily: "chrome", protocolVersion: 1 }),
  });
  assert.equal(pageClientResponse.status, 200);
  assert.equal(pageClientResponse.headers.get("access-control-allow-origin"), baseUrl);
});

test("browser source contains free STT and TTS implementations", async () => {
  const source = await readFile(`${projectRoot}/public/app.js`, "utf8");
  assert.match(source, /webkitSpeechRecognition/u);
  assert.match(source, /SpeechSynthesisUtterance/u);
  assert.match(source, /DEFAULT_SPEECH_SETTINGS\.rate/u);
  assert.match(source, /chooseVoice/u);
  assert.match(source, /TTSClient/u);
});

test("chat session routes list, create, select, and delete through the manager", async (t) => {
  const calls = [];
  const active = {
    state: "IDLE",
    snapshot: () => ({ state: "IDLE", conversation: [] }),
  };
  const context = (id) => ({
    session: { state: "IDLE", chatSession: { id, title: id }, conversation: [] },
    chatSessions: [{ id, title: id, messageCount: 0, active: true }],
    activeSessionId: id,
  });
  const sessionManager = {
    session: active,
    activeSessionId: "one",
    listSessions: () => context("one").chatSessions,
    createSession(input) { calls.push(["create", input]); return context("two"); },
    selectSession(id) { calls.push(["select", id]); return context(id); },
    deleteSession(id) { calls.push(["delete", id]); return { ...context("one"), deletedSessionId: id }; },
    snapshot: () => active.snapshot(),
    async bootstrap() { return { models: [], ...context("one") }; },
  };
  const server = createNovaServer({
    core: {},
    session: active,
    sessionManager,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const listed = await fetch(`${baseUrl}/api/sessions`).then((response) => response.json());
  assert.equal(listed.activeSessionId, "one");

  const createdResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(createdResponse.status, 201);
  assert.equal((await createdResponse.json()).activeSessionId, "two");

  const selected = await fetch(`${baseUrl}/api/sessions/active`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "one" }),
  }).then((response) => response.json());
  assert.equal(selected.activeSessionId, "one");

  const deleted = await fetch(`${baseUrl}/api/sessions/two`, {
    method: "DELETE",
  }).then((response) => response.json());
  assert.equal(deleted.deletedSessionId, "two");
  assert.deepEqual(calls, [
    ["create", {}],
    ["select", "one"],
    ["delete", "two"],
  ]);
});

test("localhost cancel endpoint signals the active Computer Controller loop", async (t) => {
  const active = { state: "COMPUTER_WORKING", snapshot: () => ({ state: "COMPUTER_WORKING" }) };
  const sessionManager = {
    session: active,
    async cancelComputerTask() {
      return { cancelled: true, session: { state: "COMPUTER_WORKING", computer: { state: "cancelling" } } };
    },
  };
  const server = createNovaServer({ core: {}, session: active, sessionManager });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/computer/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.cancelled, true);
  assert.equal(result.session.computer.state, "cancelling");
});
