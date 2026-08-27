import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { assertSafeIdentifier, resultSchemaPath } from "../config.js";

const REQUIRED_RESULT_ARRAYS = [
  "details",
  "filesChanged",
  "tests",
  "warnings",
];

export class CodexProvider {
  constructor({
    command = "codex",
    timeoutMs = 600_000,
    maxOutputBytes = 10 * 1024 * 1024,
    runner = runProcess,
  } = {}) {
    this.command = command;
    this.timeoutMs = timeoutMs;
    this.maxOutputBytes = maxOutputBytes;
    this.runner = runner;
    this.modelsCache = null;
  }

  async listModels({ refresh = false } = {}) {
    if (!refresh && this.modelsCache) {
      return this.modelsCache;
    }
    const launch = createLaunch(this.command, ["debug", "models"]);
    const processResult = await this.runner(launch.command, launch.args, {
      cwd: process.cwd(),
      timeoutMs: Math.min(this.timeoutMs, 30_000),
      maxOutputBytes: this.maxOutputBytes,
      windowsHide: true,
    });

    if (processResult.code !== 0) {
      throw new CodexBridgeError("Unable to read the installed Codex model catalog.", {
        exitCode: processResult.code,
        stderr: processResult.stderr,
      });
    }

    let catalog;
    try {
      catalog = JSON.parse(processResult.stdout);
    } catch (error) {
      throw new CodexBridgeError("Codex returned an invalid model catalog.", {
        cause: error.message,
      });
    }

    this.modelsCache = (catalog.models ?? [])
      .filter((model) => model.visibility === "list")
      .map((model) => ({
        id: model.slug,
        name: model.display_name,
        description: model.description,
        defaultReasoningEffort: model.default_reasoning_level,
        inputModalities: [...(model.input_modalities ?? ["text"])],
        supportsOriginalImageDetail: model.supports_image_detail_original === true,
        reasoningEfforts: (model.supported_reasoning_levels ?? []).map(
          (level) => level.effort,
        ),
      }));
    return this.modelsCache;
  }

  async execute(task, { onEvent } = {}) {
    const prompt = buildCoderPrompt(task);
    const sandbox = sandboxForAuthorization(task.authorization);
    const execution = await this.executeStructured({
      projectPath: task.projectPath,
      model: task.model,
      reasoningEffort: task.reasoningEffort,
      sandbox,
      schemaPath: resultSchemaPath,
      prompt,
    }, { onEvent });

    validateResult(execution.result, task.authorization);
    return execution;
  }

  async executeStructured(run, { onEvent, signal } = {}) {
    return this.executeStructuredRun(run, { onEvent, signal, images: [] });
  }

  async executeStructuredWithImages(run, { onEvent, signal } = {}) {
    if (!Array.isArray(run.images) || run.images.length === 0) {
      throw new CodexBridgeError("Computer Agent image execution requires at least one image.");
    }
    const images = await validateImagePaths(run.images);
    return this.executeStructuredRun(run, { onEvent, signal, images });
  }

  async executeStructuredRun(run, { onEvent, signal, images }) {
    const models = await this.listModels();
    validateModelSelection(models, run.model, run.reasoningEffort);
    const selectedModel = models.find((model) => model.id === run.model);
    if (images.length > 0 && !selectedModel.inputModalities?.includes("image")) {
      throw new CodexBridgeError(`Model "${run.model}" does not accept image input.`, {
        inputModalities: selectedModel.inputModalities || [],
      });
    }

    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "nova-codex-"));
    const outputPath = path.join(tempDirectory, "result.json");
    const codexArguments = buildCodexArguments({
      projectPath: run.projectPath,
      model: run.model,
      reasoningEffort: run.reasoningEffort,
      sandbox: run.sandbox,
      schemaPath: run.schemaPath,
      outputPath,
      images,
    });
    const launch = createLaunch(this.command, codexArguments);
    const startedAt = Date.now();

    try {
      const processResult = await this.runner(launch.command, launch.args, {
        cwd: run.projectPath,
        input: run.prompt,
        timeoutMs: run.timeoutMs || this.timeoutMs,
        maxOutputBytes: this.maxOutputBytes,
        windowsHide: true,
        signal,
      });
      const events = parseJsonLines(processResult.stdout);
      for (const event of events) {
        onEvent?.(event);
      }

      const threadId = events.find(
        (event) => event.type === "thread.started",
      )?.thread_id;

      if (processResult.timedOut) {
        throw new CodexBridgeError("Codex task timed out.", {
          timeoutMs: this.timeoutMs,
          threadId,
        });
      }
      if (processResult.code !== 0) {
        throw new CodexBridgeError("Codex task failed.", {
          exitCode: processResult.code,
          stderr: processResult.stderr,
          threadId,
          failedEvent: events.find((event) => event.type === "turn.failed"),
        });
      }

      const rawResult = await readFile(outputPath, "utf8");
      let result;
      try {
        result = JSON.parse(rawResult);
      } catch (error) {
        throw new CodexBridgeError("Codex final output was not valid JSON.", {
          cause: error.message,
        });
      }

      return {
        result,
        threadId: threadId ?? null,
        durationMs: Date.now() - startedAt,
        events,
        stderr: processResult.stderr,
      };
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  }
}

export class CodexBridgeError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CodexBridgeError";
    this.details = details;
  }
}

export function sandboxForAuthorization(authorization) {
  if (authorization === "read-only") {
    return "read-only";
  }
  if (authorization === "modify") {
    return "workspace-write";
  }
  throw new TypeError(`Unsupported authorization: ${authorization}`);
}

export function buildCodexArguments({
  projectPath,
  model,
  reasoningEffort,
  sandbox,
  schemaPath = resultSchemaPath,
  outputPath,
  images = [],
}) {
  assertSafeIdentifier(model, "model");
  assertSafeIdentifier(reasoningEffort, "reasoningEffort");

  const imageArguments = images.flatMap((imagePath) => ["--image", imagePath]);
  return [
    "exec",
    "--cd",
    projectPath,
    "--sandbox",
    sandbox,
    "--model",
    model,
    "--config",
    `model_reasoning_effort="${reasoningEffort}"`,
    "--output-schema",
    schemaPath,
    "--output-last-message",
    outputPath,
    "--color",
    "never",
    "--json",
    ...imageArguments,
    "-",
  ];
}

async function validateImagePaths(images) {
  if (images.length > 4) {
    throw new CodexBridgeError("A Computer Agent step may attach at most four images.");
  }
  const result = [];
  for (const input of images) {
    if (typeof input !== "string" || !path.isAbsolute(input)) {
      throw new CodexBridgeError("Codex image paths must be absolute local paths.");
    }
    if (!new Set([".png", ".jpg", ".jpeg", ".webp"]).has(path.extname(input).toLowerCase())) {
      throw new CodexBridgeError(`Unsupported Codex image type: ${path.extname(input) || "none"}`);
    }
    await access(input).catch(() => {
      throw new CodexBridgeError("Codex image input does not exist.");
    });
    result.push(path.resolve(input));
  }
  return result;
}

export function buildCoderPrompt(task) {
  const authorizationPolicy =
    task.authorization === "read-only"
      ? [
          "This task is READ-ONLY.",
          "Do not create, edit, delete, rename, or format files.",
          "Do not run commands that can modify the repository or its dependencies.",
          "Report findings only.",
        ]
      : [
          "This task is authorized for normal repository modifications.",
          "Only make changes necessary for the instruction.",
          "Do not perform destructive operations, privilege escalation, force pushes, or production changes.",
          "Run relevant checks when practical.",
        ];

  return [
    "You are Agent 2, Nova's internal coding worker.",
    "Work as a focused senior engineer and avoid conversational filler.",
    ...authorizationPolicy,
    "Do not access or modify paths outside the configured project.",
    "Return a concise final result that conforms exactly to the supplied JSON Schema.",
    "Write summary as one or two short, factual, Nova-ready spoken sentences in natural Indonesian or the language used in the task. Prefer active conversational wording such as 'Masalahnya ada di auth service' over formal report wording. Put verbose technical facts in details, not summary.",
    "Use filesChanged only for files changed by this task, not pre-existing changes.",
    "If a decision or additional authorization is required, stop and set needsUserDecision to true.",
    "",
    `Project: ${task.projectName}`,
    `Authorization: ${task.authorization}`,
    "",
    "Engineering task:",
    task.instruction,
  ].join("\n");
}

export function validateModelSelection(models, modelId, reasoningEffort) {
  const selectedModel = models.find((model) => model.id === modelId);
  if (!selectedModel) {
    throw new CodexBridgeError(`Model "${modelId}" is not available locally.`, {
      availableModels: models.map((model) => model.id),
    });
  }
  if (!selectedModel.reasoningEfforts.includes(reasoningEffort)) {
    throw new CodexBridgeError(
      `Reasoning effort "${reasoningEffort}" is not supported by ${modelId}.`,
      { supportedReasoningEfforts: selectedModel.reasoningEfforts },
    );
  }
}

export function validateResult(result, authorization) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new CodexBridgeError("Coder result must be an object.");
  }
  if (typeof result.summary !== "string" || result.summary.trim() === "") {
    throw new CodexBridgeError("Coder result is missing a summary.");
  }
  for (const field of REQUIRED_RESULT_ARRAYS) {
    if (!Array.isArray(result[field])) {
      throw new CodexBridgeError(`Coder result field "${field}" must be an array.`);
    }
  }
  if (authorization === "read-only" && result.filesChanged.length > 0) {
    throw new CodexBridgeError(
      "Coder reported file changes during a read-only task.",
      { filesChanged: result.filesChanged },
    );
  }
}

export function parseJsonLines(stdout) {
  return stdout
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new CodexBridgeError("Codex emitted invalid JSONL.", {
          line,
          cause: error.message,
        });
      }
    });
}

export function createLaunch(command, args, platform = process.platform) {
  if (platform === "win32") {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", command, ...args],
    };
  }
  return { command, args };
}

export function runProcess(command, args, options = {}) {
  const {
    cwd,
    input,
    timeoutMs = 600_000,
    maxOutputBytes = 10 * 1024 * 1024,
    windowsHide = true,
    signal,
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      shell: false,
      windowsHide,
      signal,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const finishWithError = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const append = (current, chunk, streamName) => {
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next, "utf8") > maxOutputBytes) {
        child.kill();
        finishWithError(
          new CodexBridgeError(`Codex ${streamName} exceeded the output limit.`, {
            maxOutputBytes,
          }),
        );
      }
      return next;
    };

    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk, "stdout");
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk, "stderr");
    });
    child.on("error", finishWithError);
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    timer.unref?.();

    if (input !== undefined) {
      child.stdin.end(input, "utf8");
    } else {
      child.stdin.end();
    }
  });
}
