import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CodexBridgeError,
  CodexProvider,
  buildCoderPrompt,
  buildCodexArguments,
  createLaunch,
  sandboxForAuthorization,
  validateModelSelection,
} from "../src/providers/codex.js";

const catalog = {
  models: [
    {
      slug: "gpt-5.6-sol",
      display_name: "GPT-5.6-Sol",
      description: "Test model",
      default_reasoning_level: "low",
      visibility: "list",
      input_modalities: ["text", "image"],
      supported_reasoning_levels: [
        { effort: "low" },
        { effort: "medium" },
        { effort: "high" },
      ],
    },
  ],
};

const completedResult = {
  status: "completed",
  taskType: "investigation",
  summary: "Inspected the repository.",
  details: ["Found package.json."],
  filesChanged: [],
  tests: [],
  warnings: [],
  needsUserDecision: false,
};

test("authorization maps only to least-privilege Codex sandboxes", () => {
  assert.equal(sandboxForAuthorization("read-only"), "read-only");
  assert.equal(sandboxForAuthorization("modify"), "workspace-write");
  assert.throws(() => sandboxForAuthorization("destructive"));
});

test("Codex arguments set model, effort, schema, and no danger flag", () => {
  const args = buildCodexArguments({
    projectPath: "D:\\project\\demo",
    model: "gpt-5.6-sol",
    reasoningEffort: "medium",
    sandbox: "read-only",
    schemaPath: "D:\\project\\Nova\\config\\coding-result.schema.json",
    outputPath: "D:\\temp\\result.json",
  });

  assert.ok(args.includes("--json"));
  assert.ok(args.includes("--output-schema"));
  assert.ok(args.includes('model_reasoning_effort="medium"'));
  assert.ok(!args.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.equal(args.at(-1), "-");
});

test("read-only prompt carries an explicit no-write policy", () => {
  const prompt = buildCoderPrompt({
    authorization: "read-only",
    projectName: "demo",
    instruction: "Inspect the app.",
  });

  assert.match(prompt, /READ-ONLY/u);
  assert.match(prompt, /Do not create, edit, delete/u);
  assert.match(prompt, /Inspect the app\./u);
});

test("model selection rejects unavailable efforts", () => {
  const models = [
    { id: "gpt-5.6-sol", reasoningEfforts: ["low", "medium"] },
  ];
  assert.doesNotThrow(() =>
    validateModelSelection(models, "gpt-5.6-sol", "medium"),
  );
  assert.throws(
    () => validateModelSelection(models, "gpt-5.6-sol", "ultra"),
    CodexBridgeError,
  );
});

test("provider captures a schema-shaped result and thread id", async () => {
  const calls = [];
  const runner = async (command, args) => {
    calls.push({ command, args });
    if (args.includes("models")) {
      return {
        code: 0,
        stdout: JSON.stringify(catalog),
        stderr: "",
        timedOut: false,
      };
    }

    const outputIndex = args.indexOf("--output-last-message");
    await writeFile(args[outputIndex + 1], JSON.stringify(completedResult));
    return {
      code: 0,
      stdout: [
        JSON.stringify({ type: "thread.started", thread_id: "thread-123" }),
        JSON.stringify({ type: "turn.started" }),
        JSON.stringify({ type: "turn.completed" }),
      ].join("\n"),
      stderr: "",
      timedOut: false,
    };
  };

  const provider = new CodexProvider({ runner });
  const execution = await provider.execute({
    authorization: "read-only",
    instruction: "Inspect the repository.",
    projectName: "demo",
    projectPath: process.cwd(),
    model: "gpt-5.6-sol",
    reasoningEffort: "medium",
  });

  assert.equal(execution.result.summary, completedResult.summary);
  assert.equal(execution.threadId, "thread-123");
  assert.equal(calls.length, 2);
});

test("Windows launch uses cmd without enabling Node shell mode", () => {
  const launch = createLaunch("codex", ["--version"], "win32");
  assert.match(launch.command, /cmd\.exe$/iu);
  assert.deepEqual(launch.args.slice(0, 4), ["/d", "/s", "/c", "codex"]);
});

test("image execution uses the official Codex --image argument without changing text execution", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nova-codex-image-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const imagePath = path.join(directory, "screen.png");
  await writeFile(imagePath, Buffer.from([137, 80, 78, 71]));
  const calls = [];
  const runner = async (command, args) => {
    calls.push(args);
    if (args.includes("models")) return { code: 0, stdout: JSON.stringify(catalog), stderr: "", timedOut: false };
    const outputIndex = args.indexOf("--output-last-message");
    await writeFile(args[outputIndex + 1], JSON.stringify({ status: "done" }));
    return { code: 0, stdout: JSON.stringify({ type: "turn.completed" }), stderr: "", timedOut: false };
  };
  const provider = new CodexProvider({ runner });
  await provider.executeStructuredWithImages({
    projectPath: process.cwd(),
    model: "gpt-5.6-sol",
    reasoningEffort: "medium",
    sandbox: "read-only",
    schemaPath: path.join(process.cwd(), "config", "computer-step.schema.json"),
    prompt: "Inspect the attached image.",
    images: [imagePath],
  });
  const executionArgs = calls[1];
  assert.equal(executionArgs[executionArgs.indexOf("--image") + 1], imagePath);
  assert.equal(executionArgs.at(-1), "-");
});
