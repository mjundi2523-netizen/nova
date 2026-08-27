import assert from "node:assert/strict";
import test from "node:test";

import {
  ComputerAgent,
  buildComputerStepPrompt,
  validateComputerStepResult,
} from "../src/agents/computer-agent.js";

const emptyFields = {
  target: null, path: null, url: null, text: null, keys: null, level: null,
  x: null, y: null, dx: null, dy: null, toX: null, toY: null,
  button: null, delta: null, durationMs: null, name: null, automationId: null,
  controlType: null, match: null, maxResults: null, value: null, id: null, limit: null,
};

test("Computer Agent sends the real screenshot through the provider image channel", async () => {
  const calls = [];
  const provider = {
    async executeStructuredWithImages(run) {
      calls.push(run);
      return {
        result: {
          status: "act",
          toolRequest: {
            tool: "mouse",
            action: "click",
            permission: "safe",
            ...emptyFields,
            button: "left",
          },
          expectedObservation: "Editor becomes focused",
          message: "",
        },
        threadId: "computer-thread",
        durationMs: 9,
      };
    },
  };
  const agent = new ComputerAgent({ provider, model: "gpt-5.6-terra", reasoningEffort: "medium" });
  const result = await agent.nextStep({
    goal: "Klik editor",
    observation: {
      screenshot: { path: "D:/tmp/screen.png", width: 800, height: 600, left: 0, top: 0 },
      display: { width: 800, height: 600 },
      cursor: { x: 4, y: 5 },
      uia: { activeWindow: { name: "Notepad" }, controls: [] },
    },
    history: [],
    step: 1,
    maxSteps: 25,
  });
  assert.deepEqual(calls[0].images, ["D:/tmp/screen.png"]);
  assert.equal(result.toolRequest.tool, "mouse");
  assert.equal(result.metadata.model, "gpt-5.6-terra");
});

test("Computer Agent schema validation permits one action only and validates its permission", () => {
  assert.throws(() => validateComputerStepResult({
    status: "act",
    toolRequest: null,
    expectedObservation: "something",
    message: "",
  }), /requires one tool/u);
  assert.throws(() => validateComputerStepResult({
    status: "act",
    toolRequest: { tool: "system", action: "shutdown", permission: "safe" },
    expectedObservation: "PC turns off",
    message: "",
  }), /Permission mismatch/u);
  assert.deepEqual(validateComputerStepResult({
    status: "done",
    toolRequest: null,
    expectedObservation: null,
    message: "Udah.",
  }), {
    status: "done",
    toolRequest: null,
    expectedObservation: null,
    message: "Udah.",
  });
});

test("Computer Agent prompt excludes screenshot paths and asks for one verified action", () => {
  const prompt = buildComputerStepPrompt({
    goal: "Klik Save",
    observation: {
      screenshot: { path: "D:/secret/location.png", width: 100, height: 100, left: -100, top: 0 },
      display: {}, cursor: {}, uia: { controls: [] },
    },
    history: [], step: 1, maxSteps: 25,
  });
  assert.match(prompt, /exactly ONE next structured action/u);
  assert.doesNotMatch(prompt, /secret\/location/u);
});
