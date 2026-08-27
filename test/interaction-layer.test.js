import assert from "node:assert/strict";
import test from "node:test";

import {
  InteractionLayer,
  formatWorkDisplay,
  parseModeCommand,
  resolveInteractionMode,
  summarizeWorkSpeech,
} from "../src/interaction/interaction-layer.js";
import { NovaSession } from "../src/core/session.js";

const config = {
  activeProject: "demo",
  nova: {
    defaultModel: "gpt-5.6-luna",
    defaultReasoningEffort: "low",
  },
  coder: {
    defaultModel: "gpt-5.6-sol",
    defaultReasoningEffort: "medium",
  },
};

const workResult = {
  status: "completed",
  taskType: "investigation",
  summary: "Project ini punya entry point yang rapi.",
  details: ["Script start menjalankan src/server.js.", "Test memakai Node test runner."],
  filesChanged: [],
  tests: [{ command: "npm test", result: "passed" }],
  warnings: ["Satu dependency masih versi lama."],
  needsUserDecision: false,
  metadata: {
    authorization: "read-only",
    model: "gpt-5.6-sol",
    reasoningEffort: "medium",
  },
};

function createLayer(handler) {
  const session = new NovaSession(config);
  const calls = [];
  const core = {
    async handleInput(request) {
      calls.push(request);
      session.record("user", request.text);
      return handler(request);
    },
  };
  return { layer: new InteractionLayer({ core, session }), session, calls };
}

test("long Conversation Mode responses stay complete for display and speech", async () => {
  const longReply = [
    "AI agent menerima tujuan dari user.",
    "Lalu, agent memahami konteks yang tersedia.",
    "Ia menyusun langkah kerja.",
    "Kalau perlu, agent memakai tool.",
    "Hasil tool masuk lagi ke konteks.",
    "Agent mengecek apakah tujuannya sudah tercapai.",
    "Kalau belum, prosesnya berlanjut.",
    "Semua bagian ini penting dan tidak boleh dipotong.",
  ].join("\n\n");
  const { layer } = createLayer(async () => ({
    canonicalResponse: { type: "text", text: longReply },
    reply: longReply,
    action: "respond",
    codingResult: null,
    metadata: { nova: null, coder: null },
  }));

  const result = await layer.handleInput({
    text: "Nova, jelasin panjang tentang gimana AI agent bekerja. Jangan diringkas.",
  });

  assert.equal(result.mode, "conversation");
  assert.equal(result.reply, longReply);
  assert.equal(result.spokenText, longReply);
  assert.equal(result.session.conversation.at(-1).speechText, longReply);
});

test("Work Mode retains full technical detail but speaks one complete work summary", async () => {
  const { layer, calls } = createLayer(async () => ({
    canonicalResponse: { type: "work-result", result: workResult },
    reply: "Gue cek dulu.",
    action: "invoke-coder",
    codingResult: workResult,
    metadata: { nova: null, coder: workResult.metadata },
  }));

  const result = await layer.handleInput({
    text: "Suruh coder cek package.json dan jelaskan project ini.",
  });

  assert.equal(result.mode, "work");
  assert.equal(calls[0].interactionMode, "work");
  assert.match(result.reply, /Script start menjalankan src\/server\.js/u);
  assert.match(result.reply, /npm test: passed/u);
  assert.match(result.reply, /Satu dependency masih versi lama/u);
  assert.equal(
    result.spokenText,
    "Coder-nya udah selesai. Project ini punya entry point yang rapi. Belum ada file yang gue ubah, dan test-nya lolos. Catatan pentingnya, satu dependency masih versi lama.",
  );
});

test("work follow-ups resolve to Conversation Mode without becoming execution", async () => {
  const { layer, calls } = createLayer(async ({ text }) => ({
    canonicalResponse: { type: "text", text: `Jawaban: ${text}` },
    reply: `Jawaban: ${text}`,
    action: "respond",
    codingResult: null,
    metadata: { nova: null, coder: null },
  }));

  await layer.handleInput({ text: "Menurut lu project ini struktur awalnya bagus nggak?" });
  await layer.handleInput({ text: "Jelasin lengkap hasil coder tadi, jangan diringkas." });

  assert.deepEqual(calls.map((call) => call.interactionMode), [
    "conversation",
    "conversation",
  ]);
});

test("explicit execution resolves to Work Mode", () => {
  assert.equal(resolveInteractionMode("Fix yang tadi."), "work");
  assert.equal(resolveInteractionMode("Jalankan test."), "work");
  assert.equal(resolveInteractionMode("Menurut lu perlu refactor nggak?"), "conversation");
});

test("Conversation remains available when the dedicated Desktop Agent fails", async () => {
  const session = new NovaSession(config);
  const core = {
    async handleInput({ text }) {
      session.record("user", text);
      return {
        canonicalResponse: { type: "text", text: "Masih bisa ngobrol." },
        reply: "Masih bisa ngobrol.",
        action: "respond",
        codingResult: null,
        metadata: { nova: null, coder: null },
      };
    },
  };
  const desktopControl = { async handleInput() { return null; } };
  const desktopAgent = { async interpret() { throw new Error("offline"); } };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const layer = new InteractionLayer({ core, session, desktopControl, desktopAgent });
    const result = await layer.handleInput({ text: "Hey Nova, apa kabar?" });
    assert.equal(result.reply, "Masih bisa ngobrol.");
    assert.equal(result.action, "respond");
  } finally {
    console.warn = originalWarn;
  }
});

test("Interaction Layer sends visual multi-step goals to Computer Controller while preserving the desktop fast path", async () => {
  const session = new NovaSession(config);
  let coreCalled = false;
  const calls = [];
  const layer = new InteractionLayer({
    core: { async handleInput() { coreCalled = true; } },
    session,
    sessionId: "chat-vision",
    desktopControl: { async handleInput() { return null; } },
    desktopAgent: {
      async interpret() {
        return {
          route: "invoke-computer",
          request: null,
          computerGoal: "Tutup popup yang ada di layar.",
          reply: "",
          metadata: { model: "luna" },
        };
      },
    },
    computerController: {
      async handlePendingInput() { return null; },
      async start(input) {
        calls.push(input);
        return { action: "invoke-computer", reply: "Udah.", session: session.snapshot() };
      },
    },
  });
  const result = await layer.handleInput({ text: "Tutup popup yang ada di layar." });
  assert.equal(result.action, "invoke-computer");
  assert.equal(calls[0].sessionId, "chat-vision");
  assert.equal(calls[0].goal, "Tutup popup yang ada di layar.");
  assert.equal(coreCalled, false);
});

test("manual and spoken mode controls update session state", async () => {
  const { layer, session } = createLayer(async () => assert.fail("mode command should not reach core"));

  assert.equal(parseModeCommand("Nova, masuk conversation mode."), "conversation");
  assert.equal(parseModeCommand("Work mode."), "work");
  assert.equal(parseModeCommand("Balik auto."), "auto");

  await layer.handleInput({ text: "Sekarang fokus kerja." });
  assert.equal(session.interactionMode, "work");
  assert.equal(session.lastResolvedMode, "work");

  layer.updateMode("conversation");
  assert.equal(resolveInteractionMode("Fix yang tadi.", session.interactionMode), "conversation");

  await layer.handleInput({ text: "Balik auto." });
  assert.equal(session.interactionMode, "auto");
  assert.equal(session.lastResolvedMode, "conversation");
});

test("work presentation helpers preserve details and do not truncate their selected summary", () => {
  const display = formatWorkDisplay(workResult);
  const speech = summarizeWorkSpeech(workResult);
  assert.match(display, /Details[\s\S]*Node test runner/u);
  assert.match(display, /Warnings[\s\S]*dependency/u);
  assert.match(speech, /Catatan pentingnya/u);
  assert.doesNotMatch(speech, /Details/u);
});
