import assert from "node:assert/strict";
import test from "node:test";

import { NovaCore } from "../src/core/nova.js";
import { NovaSession, NOVA_STATES } from "../src/core/session.js";

const models = [
  {
    id: "gpt-5.6-sol",
    name: "GPT-5.6-Sol",
    defaultReasoningEffort: "low",
    reasoningEfforts: ["low", "medium", "high"],
  },
  {
    id: "gpt-5.6-luna",
    name: "GPT-5.6-Luna",
    defaultReasoningEffort: "medium",
    reasoningEfforts: ["low", "medium", "high"],
  },
];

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

function createCore(interpretation) {
  const session = new NovaSession(config);
  const calls = [];
  const codingAgent = {
    async listModels() {
      return models;
    },
    async execute(task) {
      calls.push(task);
      return {
        status: "completed",
        taskType: task.authorization === "modify" ? "implementation" : "investigation",
        summary: "Package scripts were inspected.",
        details: [],
        filesChanged: task.authorization === "modify" ? ["package.json"] : [],
        tests: [],
        warnings: [],
        needsUserDecision: false,
        metadata: {
          authorization: task.authorization,
          model: task.model,
          reasoningEffort: task.reasoningEffort,
          override: task.isOverride,
        },
      };
    },
  };
  const conversationAgent = {
    async interpret() {
      return {
        ...interpretation,
        metadata: {
          model: "gpt-5.6-luna",
          reasoningEffort: "low",
        },
      };
    },
  };
  return {
    core: new NovaCore({ config, session, conversationAgent, codingAgent }),
    session,
    calls,
  };
}

test("Nova Core invokes Coder and preserves the canonical work result", async () => {
  const { core, session, calls } = createCore({
    action: "invoke-coder",
    reply: "Gue cek dulu.",
    codingTask: {
      authorization: "read-only",
      instruction: "Inspect package.json.",
      model: null,
      reasoningEffort: null,
    },
    settingsChange: null,
  });

  const result = await core.handleInput({
    text: "Suruh coder cek package.json, jangan ubah file.",
    interactionMode: "work",
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, "read-only");
  assert.equal(result.canonicalResponse.type, "work-result");
  assert.equal(result.canonicalResponse.result.summary, "Package scripts were inspected.");
  assert.equal(session.state, NOVA_STATES.IDLE);
  assert.equal(session.lastCodingResult.status, "completed");
});

test("explicit no-write language blocks a mistaken modify classification", async () => {
  const { core, session, calls } = createCore({
    action: "invoke-coder",
    reply: "Gue fix.",
    codingTask: {
      authorization: "modify",
      instruction: "Modify package.json.",
      model: null,
      reasoningEffort: null,
    },
    settingsChange: null,
  });

  const result = await core.handleInput({
    text: "Cek package.json tapi jangan ubah file.",
    interactionMode: "work",
  });

  assert.equal(calls.length, 0);
  assert.equal(session.state, NOVA_STATES.WAITING_FOR_USER);
  assert.match(result.reply, /belum jalanin task modify/u);
});

test("one-task override is visible and does not change the session default", async () => {
  const { core, session, calls } = createCore({
    action: "invoke-coder",
    reply: "Gue cek.",
    codingTask: {
      authorization: "read-only",
      instruction: "Inspect.",
      model: null,
      reasoningEffort: null,
    },
    settingsChange: null,
  });

  await core.handleInput({
    text: "Cek ini.",
    coderOverride: { reasoningEffort: "high" },
    interactionMode: "work",
  });

  assert.equal(calls[0].reasoningEffort, "high");
  assert.equal(calls[0].isOverride, true);
  assert.equal(session.settings.coder.reasoningEffort, "medium");
});

test("Conversation Mode does not execute an incorrectly proposed Coder task", async () => {
  const { core, calls } = createCore({
    action: "invoke-coder",
    reply: "Gue cek dulu.",
    codingTask: {
      authorization: "read-only",
      instruction: "Inspect again.",
      model: null,
      reasoningEffort: null,
    },
    settingsChange: null,
  });

  const result = await core.handleInput({
    text: "Menurut lu hasil tadi riskan nggak?",
    interactionMode: "conversation",
  });

  assert.equal(calls.length, 0);
  assert.equal(result.action, "respond");
  assert.match(result.reply, /Coder belum gue jalanin/u);
});
