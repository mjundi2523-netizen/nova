import assert from "node:assert/strict";
import test from "node:test";

import {
  DesktopAgent,
  buildDesktopIntentPrompt,
  compactDesktopRequest,
  validateDesktopIntentResult,
} from "../src/agents/desktop-agent.js";

const session = {
  conversation: [
    { role: "user", text: "Musiknya lagi jalan di Brave." },
    { role: "nova", text: "Oke." },
  ],
};

test("Desktop Agent uses its own model settings and dedicated structured schema", async () => {
  const calls = [];
  const provider = {
    async executeStructured(run) {
      calls.push(run);
      return {
        result: {
          route: "invoke-desktop",
          reply: "",
          request: {
            tool: "media",
            action: "volume_up",
            permission: "safe",
            target: null,
            path: null,
            url: null,
            text: null,
            level: null,
            keys: null,
          },
        },
        threadId: "desktop-thread",
        durationMs: 12,
      };
    },
  };
  const agent = new DesktopAgent({
    provider,
    activeProject: "demo",
    activeProjectPath: "D:/project/demo",
    websites: { youtube: "https://www.youtube.com/" },
    model: "gpt-5.6-luna",
    reasoningEffort: "low",
  });

  const result = await agent.interpret({
    input: "Bisa tolong naikin volume music di Brave?",
    session,
  });

  assert.equal(calls[0].model, "gpt-5.6-luna");
  assert.equal(calls[0].reasoningEffort, "low");
  assert.match(calls[0].schemaPath, /desktop-intent\.schema\.json$/u);
  assert.deepEqual(result.request, {
    tool: "media",
    action: "volume_up",
    permission: "safe",
  });
});

test("Desktop Agent prompt distinguishes PC actions from coding work", () => {
  const prompt = buildDesktopIntentPrompt({
    input: "Tolong naikin volume music di Brave.",
    session,
    activeProject: "demo",
    activeProjectPath: "D:/project/demo",
    websites: {},
  });

  assert.match(prompt, /dedicated semantic router/u);
  assert.match(prompt, /Do not require a fixed command phrase/u);
  assert.match(prompt, /coding\/repository work/u);
  assert.match(prompt, /naikin volume music di Brave/u);
  assert.match(prompt, /media\.volume_up/u);
  assert.match(prompt, /Volume Mixer/u);
});

test("Desktop Agent rejects malformed routing results", () => {
  assert.throws(() => validateDesktopIntentResult({
    route: "invoke-desktop",
    reply: "",
    request: null,
  }));
  assert.throws(() => validateDesktopIntentResult({
    route: "no-match",
    reply: "not empty",
    request: null,
  }));
  assert.deepEqual(compactDesktopRequest({
    tool: "media",
    action: "mute",
    permission: "safe",
    target: null,
  }), {
    tool: "media",
    action: "mute",
    permission: "safe",
  });
});

test("Desktop Agent can route visual multi-step goals without attaching a desktop request", () => {
  const result = {
    route: "invoke-computer",
    reply: "",
    request: null,
    computerGoal: "Buka YouTube terus cari tutorial VLAN dan berhenti di hasil pencarian.",
  };
  assert.doesNotThrow(() => validateDesktopIntentResult(result));
  assert.throws(() => validateDesktopIntentResult({ ...result, computerGoal: "" }));
  const prompt = buildDesktopIntentPrompt({
    input: result.computerGoal,
    session,
    activeProject: "demo",
    activeProjectPath: "D:/project/demo",
    websites: {},
  });
  assert.match(prompt, /invoke-computer/u);
  assert.match(prompt, /Simple commands/u);
});
