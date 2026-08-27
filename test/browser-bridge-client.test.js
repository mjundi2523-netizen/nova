import assert from "node:assert/strict";
import test from "node:test";

import { startBrowserBridgeClient } from "../public/browser-bridge-client.js";

test("Nova UI starts same-origin browser polling only after the extension relay is ready", async (t) => {
  const previousLocation = globalThis.location;
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: "http://127.0.0.1:4310" },
  });
  t.after(() => {
    if (previousLocation === undefined) delete globalThis.location;
    else Object.defineProperty(globalThis, "location", { configurable: true, value: previousLocation });
  });

  const listeners = new Map();
  const messages = [];
  const windowObject = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type) { listeners.delete(type); },
    postMessage(message, origin) { messages.push({ message, origin }); },
  };
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/register")) {
      return {
        ok: true,
        status: 200,
        async json() { return { token: "safe-browser-token-1234567890" }; },
      };
    }
    return new Promise(() => {});
  };
  const client = startBrowserBridgeClient({
    windowObject,
    fetchImpl,
    createId: () => "browser-client-test-id",
  });
  t.after(() => client.stop());

  assert.deepEqual(messages[0], {
    message: { source: "nova-browser-page", type: "ping", relayVersion: 1 },
    origin: "http://127.0.0.1:4310",
  });
  listeners.get("message")({
    source: windowObject,
    origin: "http://127.0.0.1:4310",
    data: { source: "nova-browser-extension", type: "ready", relayVersion: 1 },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls[0].url, "/api/browser-bridge/register");
  assert.equal(JSON.parse(calls[0].options.body).clientKind, "page");
  assert.equal(calls[1].url, "/api/browser-bridge/next");
  assert.equal(calls[1].options.headers.Authorization, "Bearer safe-browser-token-1234567890");
});
