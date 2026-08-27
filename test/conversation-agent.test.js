import assert from "node:assert/strict";
import test from "node:test";

import {
  buildConversationPrompt,
  validateConversationResult,
} from "../src/agents/conversation-agent.js";

test("conversation prompt preserves authorization boundaries and context", () => {
  const prompt = buildConversationPrompt({
    input: "Suruh coder cek package.json, jangan ubah file.",
    activeProject: "demo",
    settings: {
      nova: { model: "gpt-5.6-luna", reasoningEffort: "low" },
      coder: { model: "gpt-5.6-sol", reasoningEffort: "medium" },
    },
    session: {
      conversation: [],
      lastCodingTask: null,
      lastCodingResult: null,
      pendingCoderOverride: null,
    },
    interactionMode: "conversation",
  });

  assert.match(prompt, /Discussion.*not authorization/u);
  assert.match(prompt, /Use read-only/u);
  assert.match(prompt, /Write for the ear/u);
  assert.match(prompt, /never impose a sentence or paragraph limit/u);
  assert.match(prompt, /full canonical response/u);
  assert.match(prompt, /Conversation Mode must never invoke Coder/u);
  assert.match(prompt, /jangan ubah file/u);
  assert.match(prompt, /gpt-5\.6-sol/u);
});

test("conversation result requires a valid coder task for invoke-coder", () => {
  assert.doesNotThrow(() =>
    validateConversationResult({
      action: "invoke-coder",
      reply: "",
      codingTask: {
        authorization: "read-only",
        instruction: "Inspect package.json.",
        model: null,
        reasoningEffort: null,
      },
      settingsChange: null,
    }),
  );

  assert.throws(() =>
    validateConversationResult({
      action: "invoke-coder",
      reply: "Gue cek dulu.",
      codingTask: null,
      settingsChange: null,
    }),
  );

  assert.throws(() =>
    validateConversationResult({
      action: "respond",
      reply: "",
      codingTask: null,
      settingsChange: null,
    }),
  );

  assert.doesNotThrow(() =>
    validateConversationResult({
      action: "respond",
      reply: "Detail lengkap ada di layar.",
      codingTask: null,
      settingsChange: null,
    }),
  );
});
