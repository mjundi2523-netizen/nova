import assert from "node:assert/strict";
import test from "node:test";

import { NovaSession } from "../src/core/session.js";
import { InteractionLayer } from "../src/interaction/interaction-layer.js";
import { DesktopControl } from "../src/tools/desktop-control.js";
import { DesktopToolError, DesktopToolRouter } from "../src/tools/router.js";

const config = {
  activeProject: "demo",
  nova: { defaultModel: "gpt-5.6-luna", defaultReasoningEffort: "low" },
  coder: { defaultModel: "gpt-5.6-sol", defaultReasoningEffort: "medium" },
};

function setup({ applicationFailure = false, desktopAgent = null, adapterResult = null, computerController = null } = {}) {
  const calls = [];
  const adapter = {
    async execute(action, request) {
      calls.push({ action, request });
      if (applicationFailure) {
        throw new DesktopToolError("Application is missing", {
          code: "application_not_found",
          statusCode: 404,
        });
      }
      return adapterResult || { pid: 10 };
    },
  };
  const router = new DesktopToolRouter({
    adapters: {
      applications: adapter,
      browser: adapter,
      keyboard: adapter,
      media: adapter,
      filesystem: adapter,
      system: adapter,
    },
    auditLog: { async write() {} },
  });
  const desktopControl = new DesktopControl({
    router,
    activeProjectPath: "D:/project/demo",
    websites: { youtube: "https://www.youtube.com/" },
  });
  const session = new NovaSession(config);
  const core = { async handleInput() { throw new Error("Desktop command reached Nova Core."); } };
  const layer = new InteractionLayer({ core, session, desktopControl, desktopAgent, computerController });
  return { calls, layer, session };
}

test("interaction layer routes a desktop command without invoking conversation or coder", async () => {
  const { calls, layer, session } = setup();
  const result = await layer.handleInput({ text: "Nova, buka Notepad." });

  assert.equal(result.action, "invoke-desktop");
  assert.equal(result.reply, "Oke, gue buka Notepad.");
  assert.equal(calls[0].request.target, "notepad");
  assert.equal(session.state, "IDLE");
  assert.deepEqual(session.conversation.map((item) => item.role), ["user", "nova"]);
});

test("dedicated Desktop Agent routes free-form technical language into Work Mode", async () => {
  const desktopAgent = {
    async interpret() {
      return {
        route: "invoke-desktop",
        reply: "",
        request: {
          tool: "media",
          action: "volume_up",
          permission: "safe",
        },
        metadata: {
          model: "gpt-5.6-terra",
          reasoningEffort: "medium",
        },
      };
    },
  };
  const { calls, layer, session } = setup({ desktopAgent });

  const result = await layer.handleInput({
    text: "Bisa tolong naikin volume music di Brave?",
  });

  assert.equal(result.action, "invoke-desktop");
  assert.equal(result.mode, "work");
  assert.equal(session.lastResolvedMode, "work");
  assert.equal(calls[0].request.tool, "media");
  assert.equal(calls[0].request.action, "volume_up");
  assert.equal(result.session.conversation.at(-1).metadata.desktopAgent.model, "gpt-5.6-terra");
});

test("invalid application fails gracefully and does not crash the chat request", async () => {
  const { layer } = setup({ applicationFailure: true });
  const result = await layer.handleInput({ text: "Nova, buka aplikasi yang tidak ada." });
  assert.equal(result.desktopResult.status, "failed");
  assert.match(result.reply, /nggak nemu aplikasi/u);
});

test("destructive request needs a specific confirmation and never calls an adapter", async () => {
  const { calls, layer, session } = setup();
  const pending = await layer.handleInput({ text: "Nova, hapus folder project." });
  assert.equal(pending.desktopResult.status, "confirmation-required");
  assert.equal(session.state, "WAITING_FOR_USER");
  assert.equal(calls.length, 0);

  const weak = await layer.handleInput({ text: "iya" });
  assert.equal(weak.desktopResult.status, "confirmation-required");
  assert.match(weak.reply, /konfirmasi yang spesifik/u);
  assert.equal(calls.length, 0);

  const exact = await layer.handleInput({ text: session.pendingDesktopConfirmation.phrase });
  assert.equal(exact.desktopResult.status, "failed");
  assert.match(exact.reply, /nggak hapus apa pun/u);
  assert.equal(calls.length, 0);
});

test("shutdown requires strong confirmation before the system adapter can run", async () => {
  const { calls, layer, session } = setup();
  const pending = await layer.handleInput({ text: "Nova, matiin PC ini." });
  assert.equal(pending.desktopResult.status, "confirmation-required");
  assert.equal(session.pendingDesktopConfirmation.phrase, "konfirmasi matikan pc");
  assert.equal(calls.length, 0);

  const confirmed = await layer.handleInput({ text: "konfirmasi matikan pc" });
  assert.equal(confirmed.desktopResult.status, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.tool, "system");
  assert.equal(calls[0].request.action, "shutdown");
});

test("three YouTube tabs bypass Desktop Agent and Computer Agent vision", async () => {
  let desktopAgentCalls = 0;
  let computerStarts = 0;
  const { calls, layer } = setup({
    adapterResult: {
      closed: 3,
      remaining: 0,
      protectedPresent: true,
      verified: true,
      timings: { verificationMs: 2 },
    },
    desktopAgent: { async interpret() { desktopAgentCalls += 1; return null; } },
    computerController: {
      async handlePendingInput() { return null; },
      async start() { computerStarts += 1; },
    },
  });
  const result = await layer.handleInput({
    text: "Tutup 3 tab YouTube yang sedang terbuka di Chrome.",
  });
  assert.equal(result.action, "invoke-desktop");
  assert.equal(calls[0].request.action, "close_tabs");
  assert.equal(calls[0].request.hostname, "youtube.com");
  assert.equal(desktopAgentCalls, 0);
  assert.equal(computerStarts, 0);
  assert.equal(result.desktopResult.performance.kind, "browser-direct");
  assert.match(result.reply, /Tiga tab youtube\.com gue tutup/u);
});
