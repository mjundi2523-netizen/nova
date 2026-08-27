import assert from "node:assert/strict";
import test from "node:test";

import { CodingAgent } from "../src/agents/coding-agent.js";

test("CodingAgent applies defaults without persisting task overrides", async () => {
  const calls = [];
  const provider = {
    async execute(task) {
      calls.push(task);
      return {
        result: {
          status: "completed",
          taskType: "investigation",
          summary: "Done.",
          details: [],
          filesChanged: [],
          tests: [],
          warnings: [],
          needsUserDecision: false,
        },
        threadId: "thread-1",
        durationMs: 10,
      };
    },
  };
  const config = {
    activeProject: "demo",
    projects: { demo: process.cwd() },
    coder: {
      defaultModel: "gpt-5.6-sol",
      defaultReasoningEffort: "medium",
    },
  };
  const agent = new CodingAgent({ config, provider });

  const overridden = await agent.execute({
    authorization: "read-only",
    instruction: "Inspect.",
    reasoningEffort: "high",
  });
  const normal = await agent.execute({
    authorization: "read-only",
    instruction: "Inspect again.",
  });

  assert.equal(overridden.metadata.reasoningEffort, "high");
  assert.equal(overridden.metadata.override, true);
  assert.equal(normal.metadata.reasoningEffort, "medium");
  assert.equal(normal.metadata.override, false);
  assert.equal(calls[1].reasoningEffort, "medium");
});
