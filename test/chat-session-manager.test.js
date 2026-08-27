import assert from "node:assert/strict";
import test from "node:test";

import { ChatSessionManager } from "../src/core/chat-session-manager.js";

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

const models = [
  {
    id: "gpt-5.6-luna",
    defaultReasoningEffort: "low",
    reasoningEfforts: ["low", "medium"],
  },
  {
    id: "gpt-5.6-sol",
    defaultReasoningEffort: "medium",
    reasoningEfforts: ["medium", "high"],
  },
];

function createManager() {
  let id = 0;
  let timestamp = 0;
  const codingAgent = {
    async listModels() { return models; },
    async execute() { throw new Error("Coder should not run in this test."); },
  };
  const conversationAgent = {
    async interpret({ input }) {
      return {
        action: "respond",
        reply: `Jawaban untuk: ${input}`,
        codingTask: null,
        settingsChange: null,
        metadata: { model: "gpt-5.6-luna", reasoningEffort: "low" },
      };
    },
  };
  return new ChatSessionManager({
    config,
    codingAgent,
    conversationAgent,
    createId: () => `session-${++id}`,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, timestamp++)).toISOString(),
  });
}

test("chat sessions keep isolated conversation and interaction context", async () => {
  const manager = createManager();
  const firstId = manager.activeSessionId;
  await manager.handleInput({ text: "Ngobrol soal spacetime." });
  manager.updateMode("work");

  const second = manager.createSession();
  const secondId = second.activeSessionId;
  assert.notEqual(secondId, firstId);
  assert.equal(second.session.conversation.length, 0);
  assert.equal(second.session.interaction.mode, "auto");
  await manager.handleInput({ text: "Bahas musik." });

  const restored = manager.selectSession(firstId);
  assert.equal(restored.session.interaction.mode, "work");
  assert.deepEqual(
    restored.session.conversation.map((item) => item.text),
    ["Ngobrol soal spacetime.", "Jawaban untuk: Ngobrol soal spacetime."],
  );
  assert.doesNotMatch(JSON.stringify(restored.session.conversation), /musik/iu);
});

test("new sessions receive an automatic title from their first message", async () => {
  const manager = createManager();
  await manager.handleInput({ text: "Nova, jelasin arsitektur project ini dengan lengkap" });

  const [item] = manager.listSessions();
  assert.equal(item.title, "jelasin arsitektur project ini dengan lengkap");
  assert.equal(item.messageCount, 2);
});

test("deleting sessions selects a remaining chat and always leaves one session", () => {
  const manager = createManager();
  const firstId = manager.activeSessionId;
  const secondId = manager.createSession().activeSessionId;

  const afterSecondDelete = manager.deleteSession(secondId);
  assert.equal(afterSecondDelete.activeSessionId, firstId);
  assert.equal(afterSecondDelete.chatSessions.length, 1);

  const afterLastDelete = manager.deleteSession(firstId);
  assert.equal(afterLastDelete.chatSessions.length, 1);
  assert.notEqual(afterLastDelete.activeSessionId, firstId);
  assert.equal(afterLastDelete.session.conversation.length, 0);
});

test("bootstrap includes active session metadata and selector data", async () => {
  const manager = createManager();
  const bootstrap = await manager.bootstrap();
  assert.equal(bootstrap.activeSessionId, "session-1");
  assert.equal(bootstrap.session.chatSession.id, "session-1");
  assert.equal(bootstrap.chatSessions.length, 1);
  assert.equal(bootstrap.models.length, 2);
});
