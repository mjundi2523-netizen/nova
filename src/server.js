#!/usr/bin/env node

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createNovaRuntime } from "./bootstrap.js";
import { defaultConfigPath, projectRoot } from "./config.js";

const publicDirectory = path.join(projectRoot, "public");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BROWSER_BRIDGE_BODY_BYTES = 512 * 1024;
const MAX_TTS_TEXT_LENGTH = 4_000;
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/browser-bridge-client.js", ["browser-bridge-client.js", "text/javascript; charset=utf-8"]],
  ["/speech.js", ["speech.js", "text/javascript; charset=utf-8"]],
  ["/tts-client.js", ["tts-client.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
]);

export function createNovaServer({
  core,
  interactionLayer = null,
  session,
  sessionManager = null,
  ttsRouter = null,
  browserBridge = null,
  staticRoot = publicDirectory,
}) {
  return http.createServer(async (request, response) => {
    setSecurityHeaders(response);

    try {
      enforceLocalHost(request);
      const url = new URL(request.url, "http://127.0.0.1");

      if (request.method === "OPTIONS" && url.pathname.startsWith("/api/browser-bridge/")) {
        const origin = requireBrowserBridgeOrigin(request);
        setBrowserBridgeHeaders(response, origin);
        response.writeHead(204);
        return response.end();
      }

      if (request.method === "POST" && url.pathname === "/api/browser-bridge/register") {
        requireBrowserBridge(browserBridge);
        const origin = requireBrowserBridgeOrigin(request);
        const body = await readJsonBody(request);
        setBrowserBridgeHeaders(response, origin);
        return sendJson(response, 200, browserBridge.register(body));
      }

      if (request.method === "GET" && url.pathname === "/api/browser-bridge/next") {
        requireBrowserBridge(browserBridge);
        const origin = requireBrowserBridgeOrigin(request);
        const credentials = readBridgeCredentials(request);
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once("close", abort);
        const command = await browserBridge.next(credentials, { signal: controller.signal });
        response.removeListener("close", abort);
        if (controller.signal.aborted || response.destroyed) return;
        setBrowserBridgeHeaders(response, origin);
        if (!command) {
          response.writeHead(204, { "Cache-Control": "no-store" });
          return response.end();
        }
        return sendJson(response, 200, command);
      }

      if (request.method === "POST" && url.pathname === "/api/browser-bridge/result") {
        requireBrowserBridge(browserBridge);
        const origin = requireBrowserBridgeOrigin(request);
        const credentials = readBridgeCredentials(request);
        const body = await readJsonBody(request, MAX_BROWSER_BRIDGE_BODY_BYTES);
        setBrowserBridgeHeaders(response, origin);
        return sendJson(response, 200, browserBridge.complete({ ...credentials, ...body }));
      }

      if (request.method === "POST" && url.pathname === "/api/browser-bridge/diagnostic") {
        requireBrowserBridge(browserBridge);
        requireBrowserBridgeOrigin(request);
        const body = await readJsonBody(request, 4 * 1024);
        return sendJson(response, 200, browserBridge.recordDiagnostic(body));
      }

      if (request.method === "GET" && url.pathname === "/api/health") {
        return sendJson(response, 200, {
          status: "ok",
          state: sessionManager?.session.state ?? session.state,
          timestamp: new Date().toISOString(),
        });
      }

      if (request.method === "GET" && url.pathname === "/api/bootstrap") {
        const refreshModels = url.searchParams.get("refresh") === "1";
        const bootstrapTarget = sessionManager || core;
        return sendJson(response, 200, await bootstrapTarget.bootstrap({ refreshModels }));
      }

      if (request.method === "GET" && url.pathname === "/api/state") {
        return sendJson(
          response,
          200,
          sessionManager ? sessionManager.snapshot() : session.snapshot(),
        );
      }

      if (request.method === "GET" && url.pathname === "/api/sessions") {
        requireSessionManager(sessionManager);
        return sendJson(response, 200, {
          chatSessions: sessionManager.listSessions(),
          activeSessionId: sessionManager.activeSessionId,
        });
      }

      if (request.method === "POST" && url.pathname === "/api/sessions") {
        requireSessionManager(sessionManager);
        const body = await readJsonBody(request);
        const options = typeof body.title === "string" ? { title: body.title } : {};
        return sendJson(response, 201, sessionManager.createSession(options));
      }

      if (request.method === "PUT" && url.pathname === "/api/sessions/active") {
        requireSessionManager(sessionManager);
        const body = await readJsonBody(request);
        return sendJson(response, 200, sessionManager.selectSession(body.id));
      }

      const deleteSessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/u);
      if (request.method === "DELETE" && deleteSessionMatch) {
        requireSessionManager(sessionManager);
        return sendJson(
          response,
          200,
          sessionManager.deleteSession(decodeURIComponent(deleteSessionMatch[1])),
        );
      }

      if (request.method === "GET" && url.pathname === "/api/tts/status") {
        return sendJson(
          response,
          200,
          ttsRouter?.status() || browserOnlyTtsStatus(),
        );
      }

      if (request.method === "POST" && url.pathname === "/api/tts") {
        const body = await readJsonBody(request);
        const input = validateTtsRequest(body);
        const result = ttsRouter
          ? await ttsRouter.speak(input.text, input.options)
          : browserFallbackResult();
        return sendTtsResult(response, result);
      }

      if (request.method === "POST" && url.pathname === "/api/chat") {
        const body = await readJsonBody(request);
        const handler = sessionManager || interactionLayer || core;
        return sendJson(response, 200, await handler.handleInput(body));
      }

      if (request.method === "POST" && url.pathname === "/api/computer/cancel") {
        requireSessionManager(sessionManager);
        return sendJson(response, 200, await sessionManager.cancelComputerTask());
      }

      if (request.method === "PUT" && url.pathname === "/api/interaction-mode") {
        if (!sessionManager && !interactionLayer) {
          const error = new Error("Interaction mode controls are unavailable.");
          error.statusCode = 501;
          throw error;
        }
        const body = await readJsonBody(request);
        const handler = sessionManager || interactionLayer;
        return sendJson(response, 200, handler.updateMode(body.mode));
      }

      if (request.method === "PUT" && url.pathname === "/api/settings") {
        const body = await readJsonBody(request);
        const handler = sessionManager || core;
        return sendJson(response, 200, await handler.updateSettings(body));
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/session/reset"
      ) {
        if (sessionManager) {
          return sendJson(response, 200, sessionManager.resetActiveSession());
        }
        session.resetConversation();
        return sendJson(response, 200, session.snapshot());
      }

      if ((request.method === "GET" || request.method === "HEAD") && STATIC_FILES.has(url.pathname)) {
        const [relativePath, contentType] = STATIC_FILES.get(url.pathname);
        return await sendStatic(
          response,
          path.join(staticRoot, relativePath),
          contentType,
          request.method === "HEAD",
        );
      }

      return sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      const statusCode = Number.isInteger(error.statusCode)
        ? error.statusCode
        : 500;
      return sendJson(response, statusCode, {
        error: error.message,
        details: statusCode >= 500 ? error.details ?? null : null,
      });
    }
  });
}

export async function startServer({ configPath = defaultConfigPath } = {}) {
  const runtime = await createNovaRuntime(configPath);
  const server = createNovaServer(runtime);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(runtime.config.server.port, runtime.config.server.host, resolve);
  });

  const address = server.address();
  const url = `http://${runtime.config.server.host}:${address.port}`;
  process.stdout.write(`Nova v0.3 running at ${url}\n`);
  return { ...runtime, server, url };
}

function enforceLocalHost(request) {
  const host = (request.headers.host || "").split(":")[0].toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost") {
    const error = new Error("Nova only accepts localhost requests.");
    error.statusCode = 403;
    throw error;
  }
}

function setSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Permissions-Policy", "microphone=(self)");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; script-src 'self'; style-src 'self'",
  );
}

function requireSessionManager(sessionManager) {
  if (sessionManager) return;
  const error = new Error("Chat session controls are unavailable.");
  error.statusCode = 501;
  throw error;
}

function requireBrowserBridge(browserBridge) {
  if (browserBridge) return;
  const error = new Error("Nova Browser Bridge is unavailable.");
  error.statusCode = 501;
  throw error;
}

function requireBrowserBridgeOrigin(request) {
  const origin = String(request.headers.origin || "");
  if (/^chrome-extension:\/\/[a-p]{32}$/u.test(origin)) return origin;
  if (!origin && String(request.headers["sec-fetch-site"] || "").toLowerCase() === "same-origin") {
    try {
      const requestOrigin = new URL(`http://${String(request.headers.host || "")}`);
      const localHost = requestOrigin.hostname === "127.0.0.1" || requestOrigin.hostname === "localhost";
      if (localHost) return requestOrigin.origin;
    } catch { }
  }
  try {
    const candidate = new URL(origin);
    const requestHost = new URL(`http://${String(request.headers.host || "")}`);
    const localHost = candidate.hostname === "127.0.0.1" || candidate.hostname === "localhost";
    const samePort = candidate.port === requestHost.port;
    if (candidate.protocol === "http:" && localHost && samePort) return candidate.origin;
  } catch { }
  const error = new Error("Nova Browser Bridge accepts only its extension or local Nova UI.");
  error.statusCode = 403;
  throw error;
}

function readBridgeCredentials(request) {
  const clientId = String(request.headers["x-nova-browser-client"] || "");
  const authorization = String(request.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{20,128})$/u);
  if (!clientId || !match) {
    const error = new Error("Browser bridge credentials are required.");
    error.statusCode = 401;
    throw error;
  }
  return { clientId, token: match[1] };
}

function setBrowserBridgeHeaders(response, origin) {
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Nova-Browser-Client");
  response.setHeader("Vary", "Origin");
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) {
      const error = new Error("Request body is too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

async function sendStatic(response, filePath, contentType, headOnly) {
  const fileStat = await stat(filePath);
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": fileStat.size,
    "Cache-Control": "no-store",
  });
  if (headOnly) return response.end();
  createReadStream(filePath).pipe(response);
}

function sendJson(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function validateTtsRequest(body) {
  if (typeof body.text !== "string" || body.text.trim() === "") {
    const error = new TypeError("TTS text is required.");
    error.statusCode = 400;
    throw error;
  }
  const text = body.text.trim();
  if (text.length > MAX_TTS_TEXT_LENGTH) {
    const error = new TypeError("TTS text is too long.");
    error.statusCode = 413;
    throw error;
  }
  return {
    text,
    options: {
      preferredProvider: typeof body.preferredProvider === "string"
        ? body.preferredProvider
        : "auto",
      skipProviders: Array.isArray(body.skipProviders)
        ? body.skipProviders.filter((value) => typeof value === "string")
        : [],
    },
  };
}

function sendTtsResult(response, result) {
  const headers = {
    "Cache-Control": "no-store",
    "X-Nova-TTS-Provider": safeHeaderValue(result.provider || "browser"),
    "X-Nova-TTS-Status": safeHeaderValue(result.status || "Local fallback"),
    "X-Nova-TTS-Voice": safeHeaderValue(result.voiceId || ""),
  };
  if (result.quotaRemaining !== null && result.quotaRemaining !== undefined) {
    headers["X-Nova-TTS-Quota-Remaining"] = safeHeaderValue(result.quotaRemaining);
  }

  if (!result.audio) {
    response.writeHead(204, headers);
    return response.end();
  }

  response.writeHead(200, {
    ...headers,
    "Content-Type": result.contentType,
    "Content-Length": result.audio.length,
  });
  return response.end(result.audio);
}

function safeHeaderValue(value) {
  return String(value).replace(/[^\x20-\x7E]/gu, "").slice(0, 256);
}

function browserFallbackResult() {
  return {
    provider: "browser",
    providerLabel: "Browser",
    voiceId: null,
    audio: null,
    contentType: null,
    quotaRemaining: null,
    status: "Local fallback",
    attempts: [],
  };
}

function browserOnlyTtsStatus() {
  return {
    defaultPreference: "auto",
    current: {
      provider: "browser",
      providerLabel: "Browser",
      status: "Local fallback",
      voiceId: null,
      updatedAt: null,
    },
    providers: {
      browser: {
        id: "browser",
        label: "Browser",
        configured: true,
        available: true,
        voiceId: null,
        quotaRemaining: null,
        lastError: null,
        lastSuccessAt: null,
      },
    },
  };
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  startServer().catch((error) => {
    process.stderr.write(`Nova failed to start: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}
