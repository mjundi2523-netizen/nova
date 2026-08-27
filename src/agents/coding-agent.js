import { resolveProject } from "../config.js";

const AUTHORIZATIONS = new Set(["read-only", "modify"]);

export class CodingAgent {
  constructor({ config, provider }) {
    this.config = config;
    this.provider = provider;
  }

  async execute(task, options = {}) {
    validateTask(task);

    const { projectName, projectPath } = resolveProject(
      this.config,
      task.project,
    );
    const model = task.model || this.config.coder.defaultModel;
    const reasoningEffort =
      task.reasoningEffort || this.config.coder.defaultReasoningEffort;
    const isOverride =
      task.isOverride ?? Boolean(task.model || task.reasoningEffort);

    const execution = await this.provider.execute(
      {
        instruction: task.instruction.trim(),
        authorization: task.authorization,
        projectName,
        projectPath,
        model,
        reasoningEffort,
      },
      options,
    );

    return {
      ...execution.result,
      metadata: {
        provider: "codex",
        project: projectName,
        projectPath,
        authorization: task.authorization,
        model,
        reasoningEffort,
        override: isOverride,
        threadId: execution.threadId,
        durationMs: execution.durationMs,
      },
    };
  }

  async listModels(options) {
    return this.provider.listModels(options);
  }
}

export function validateTask(task) {
  if (!task || typeof task !== "object") {
    throw new TypeError("A coding task object is required.");
  }
  if (typeof task.instruction !== "string" || task.instruction.trim() === "") {
    throw new TypeError("Task instruction must be a non-empty string.");
  }
  if (!AUTHORIZATIONS.has(task.authorization)) {
    throw new TypeError(
      'Task authorization must be either "read-only" or "modify".',
    );
  }
}
