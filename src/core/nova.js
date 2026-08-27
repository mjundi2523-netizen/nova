import { validateModelSelection } from "../providers/codex.js";
import { NOVA_STATES } from "./session.js";

const EXPLICIT_NO_WRITE = [
  /jangan\s+(di)?ubah/iu,
  /tanpa\s+(meng)?ubah/iu,
  /do\s+not\s+(change|edit|modify)/iu,
  /read[- ]?only/iu,
];

export class NovaCore {
  constructor({ config, session, conversationAgent, codingAgent }) {
    this.config = config;
    this.session = session;
    this.conversationAgent = conversationAgent;
    this.codingAgent = codingAgent;
    this.busy = false;
  }

  async bootstrap({ refreshModels = false } = {}) {
    const models = await this.codingAgent.listModels({
      refresh: refreshModels,
    });
    validateModelSelection(
      models,
      this.session.settings.nova.model,
      this.session.settings.nova.reasoningEffort,
    );
    validateModelSelection(
      models,
      this.session.settings.coder.model,
      this.session.settings.coder.reasoningEffort,
    );
    if (this.config.computer?.enabled) {
      validateModelSelection(
        models,
        this.session.settings.computer.model,
        this.session.settings.computer.reasoningEffort,
      );
      const computerModel = models.find((model) => model.id === this.session.settings.computer.model);
      if (!computerModel?.inputModalities?.includes("image")) {
        throw new Error(`Computer Agent model ${this.session.settings.computer.model} does not support image input.`);
      }
    }
    return { models, session: this.session.snapshot() };
  }

  async handleInput({
    text,
    coderOverride = null,
    interactionMode = "conversation",
  }) {
    if (this.busy) {
      const error = new Error("Nova is already handling another message.");
      error.statusCode = 409;
      throw error;
    }
    if (typeof text !== "string" || text.trim() === "") {
      const error = new TypeError("Message text is required.");
      error.statusCode = 400;
      throw error;
    }

    this.busy = true;
    const input = text.trim();
    this.session.record("user", input);
    this.session.setState(NOVA_STATES.THINKING, "Nova is thinking");

    try {
      const interpretation = await this.conversationAgent.interpret({
        input,
        session: this.session,
        activeProject: this.config.activeProject,
        settings: this.session.settings,
        interactionMode,
      });

      let reply = interpretation.reply;
      let action = interpretation.action;
      let codingResult = null;

      if (action === "update-settings") {
        reply = await this.applyNaturalSettingsChange(
          interpretation.settingsChange,
          reply,
        );
      }

      if (action === "invoke-coder" && interactionMode !== "work") {
        action = "respond";
        reply =
          "Kita lagi di Conversation Mode, jadi Coder belum gue jalanin. Kalau mau dieksekusi, pindah ke Work Mode dulu, ya.";
      } else if (action === "invoke-coder") {
        const task = interpretation.codingTask;
        if (
          task.authorization === "modify" &&
          EXPLICIT_NO_WRITE.some((pattern) => pattern.test(input))
        ) {
          this.session.setState(
            NOVA_STATES.WAITING_FOR_USER,
            "Waiting for clear authorization",
          );
          reply =
            "Lu bilang jangan ubah file, jadi gue belum jalanin task modify. Mau investigasi read-only aja?";
        } else {
          const pendingOverride = this.session.consumeCoderOverride();
          const effectiveOverride = normalizeOverride(
            coderOverride || pendingOverride || {
              model: task.model,
              reasoningEffort: task.reasoningEffort,
            },
          );
          const coderSettings = {
            ...this.session.settings.coder,
            ...effectiveOverride,
          };

          this.session.lastCodingTask = {
            instruction: task.instruction,
            authorization: task.authorization,
            project: this.config.activeProject,
            model: coderSettings.model,
            reasoningEffort: coderSettings.reasoningEffort,
          };
          this.session.setState(
            NOVA_STATES.CODER_WORKING,
            task.authorization === "read-only"
              ? "Coder is investigating"
              : "Coder is implementing the approved change",
          );

          codingResult = await this.codingAgent.execute({
            ...this.session.lastCodingTask,
            isOverride: Boolean(effectiveOverride),
          });
          this.session.lastCodingResult = codingResult;
        }
      }

      if (this.session.state !== NOVA_STATES.WAITING_FOR_USER) {
        this.session.setState(NOVA_STATES.IDLE, "Ready");
      }

      return {
        canonicalResponse: codingResult
          ? { type: "work-result", result: codingResult }
          : { type: "text", text: reply },
        reply,
        action,
        codingResult,
        metadata: {
          nova: interpretation.metadata,
          coder: codingResult?.metadata ?? null,
        },
      };
    } catch (error) {
      this.session.setState(NOVA_STATES.ERROR, error.message);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async updateSettings({ agent, model, reasoningEffort }) {
    if (!this.session.settings[agent]) {
      const error = new TypeError(`Unknown agent: ${agent}`);
      error.statusCode = 400;
      throw error;
    }
    const models = await this.codingAgent.listModels();
    const current = this.session.settings[agent];
    const next = compatibleSettings(models, {
      model: model || current.model,
      reasoningEffort: reasoningEffort || current.reasoningEffort,
    });
    validateModelSelection(models, next.model, next.reasoningEffort);
    if (agent === "computer") {
      const selected = models.find((model) => model.id === next.model);
      if (!selected?.inputModalities?.includes("image")) {
        const error = new TypeError(`Computer Agent model ${next.model} does not support image input.`);
        error.statusCode = 400;
        throw error;
      }
    }
    this.session.setAgentSettings(agent, next);
    return this.session.snapshot();
  }

  async applyNaturalSettingsChange(change, originalReply) {
    const models = await this.codingAgent.listModels();
    if (change.scope === "reset") {
      this.session.resetAgentSettings(change.agent);
      return originalReply;
    }

    const current = this.session.settings[change.agent];
    const next = compatibleSettings(models, {
      model: change.model || current.model,
      reasoningEffort: change.reasoningEffort || current.reasoningEffort,
    });
    validateModelSelection(models, next.model, next.reasoningEffort);

    if (change.scope === "next-task") {
      if (change.agent !== "coder") {
        this.session.setAgentSettings("nova", next);
        return `${originalReply} Setting Nova berlaku buat sesi ini.`;
      }
      this.session.setNextCoderOverride(next);
      return originalReply;
    }

    this.session.setAgentSettings(change.agent, next);
    return originalReply;
  }
}

function compatibleSettings(models, requested) {
  const model = models.find((item) => item.id === requested.model);
  if (!model) return requested;
  return {
    model: requested.model,
    reasoningEffort: model.reasoningEfforts.includes(
      requested.reasoningEffort,
    )
      ? requested.reasoningEffort
      : model.defaultReasoningEffort,
  };
}

function normalizeOverride(value) {
  if (!value || typeof value !== "object") return null;
  const override = {};
  if (typeof value.model === "string" && value.model) {
    override.model = value.model;
  }
  if (
    typeof value.reasoningEffort === "string" &&
    value.reasoningEffort
  ) {
    override.reasoningEffort = value.reasoningEffort;
  }
  return Object.keys(override).length > 0 ? override : null;
}
