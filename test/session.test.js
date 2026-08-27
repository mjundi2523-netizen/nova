import assert from "node:assert/strict";
import test from "node:test";

import { NovaSession, NOVA_STATES } from "../src/core/session.js";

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

test("session keeps RAM context and consumes one-task overrides", () => {
  const session = new NovaSession(config);
  session.record("user", "cek yang tadi");
  session.lastCodingTask = { instruction: "Inspect." };
  session.setNextCoderOverride({ reasoningEffort: "high" });

  assert.equal(session.state, NOVA_STATES.IDLE);
  assert.equal(session.conversation.length, 1);
  assert.equal(session.consumeCoderOverride().reasoningEffort, "high");
  assert.equal(session.pendingCoderOverride, null);
});

test("reset clears conversation but preserves runtime defaults", () => {
  const session = new NovaSession(config);
  session.setAgentSettings("coder", { reasoningEffort: "high" });
  session.record("user", "hello");
  session.resetConversation();

  assert.equal(session.conversation.length, 0);
  assert.equal(session.settings.coder.reasoningEffort, "high");
  assert.equal(session.state, NOVA_STATES.IDLE);
});

test("session tracks preferred and resolved interaction modes in RAM", () => {
  const session = new NovaSession(config);
  assert.deepEqual(session.snapshot().interaction, {
    mode: "auto",
    resolvedMode: "conversation",
  });

  session.setInteractionMode("work");
  assert.equal(session.lastResolvedMode, "work");
  session.setInteractionMode("auto");
  session.setResolvedInteractionMode("conversation");
  assert.deepEqual(session.snapshot().interaction, {
    mode: "auto",
    resolvedMode: "conversation",
  });
  assert.throws(() => session.setInteractionMode("invalid"));
});
