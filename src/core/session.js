export const NOVA_STATES = Object.freeze({
  IDLE: "IDLE",
  LISTENING: "LISTENING",
  THINKING: "THINKING",
  DESKTOP_WORKING: "DESKTOP_WORKING",
  WAITING_FOR_USER: "WAITING_FOR_USER",
  CODER_WORKING: "CODER_WORKING",
  COMPUTER_WORKING: "COMPUTER_WORKING",
  SPEAKING: "SPEAKING",
  ERROR: "ERROR",
});

const MAX_CONVERSATION_ITEMS = 40;
const INTERACTION_MODES = new Set(["auto", "conversation", "work"]);
const RESOLVED_INTERACTION_MODES = new Set(["conversation", "work"]);

export class NovaSession {
  constructor(config) {
    this.config = config;
    this.conversation = [];
    this.lastCodingTask = null;
    this.lastCodingResult = null;
    this.pendingProposal = null;
    this.pendingDesktopConfirmation = null;
    this.pendingComputerTask = null;
    this.lastComputerGoal = null;
    this.lastComputerResult = null;
    this.lastComputerActions = [];
    this.pendingCoderOverride = null;
    this.interactionMode = "auto";
    this.lastResolvedMode = "conversation";
    this.settings = initialSettings(config);
    this.setState(NOVA_STATES.IDLE, "Ready");
  }

  setState(state, message = state) {
    if (!Object.values(NOVA_STATES).includes(state)) {
      throw new TypeError(`Unknown Nova state: ${state}`);
    }
    this.state = state;
    this.statusMessage = message;
    this.updatedAt = new Date().toISOString();
  }

  record(role, text, metadata = null, speechText = null) {
    this.conversation.push({
      id: crypto.randomUUID(),
      role,
      text,
      ...(role === "nova" && speechText ? { speechText } : {}),
      metadata,
      createdAt: new Date().toISOString(),
    });
    if (this.conversation.length > MAX_CONVERSATION_ITEMS) {
      this.conversation.splice(
        0,
        this.conversation.length - MAX_CONVERSATION_ITEMS,
      );
    }
  }

  setAgentSettings(agent, settings) {
    if (!this.settings[agent]) {
      throw new TypeError(`Unknown agent settings target: ${agent}`);
    }
    this.settings[agent] = {
      ...this.settings[agent],
      ...settings,
      mode: "Session default",
    };
  }

  resetAgentSettings(agent) {
    const source = agent === "computer" ? {
      defaultModel: this.config.computer.agent.model,
      defaultReasoningEffort: this.config.computer.agent.reasoningEffort,
    } : this.config[agent];
    this.settings[agent] = {
      model: source.defaultModel,
      reasoningEffort: source.defaultReasoningEffort,
      mode: "Default",
    };
    if (agent === "coder") {
      this.pendingCoderOverride = null;
    }
  }

  setNextCoderOverride(override) {
    this.pendingCoderOverride = {
      ...override,
      mode: "Next task override",
    };
  }

  consumeCoderOverride() {
    const override = this.pendingCoderOverride;
    this.pendingCoderOverride = null;
    return override;
  }

  setPendingDesktopConfirmation(confirmation) {
    this.pendingDesktopConfirmation = {
      request: { ...confirmation.request },
      phrase: confirmation.phrase,
      createdAt: new Date().toISOString(),
    };
  }

  clearPendingDesktopConfirmation() {
    this.pendingDesktopConfirmation = null;
  }

  setPendingComputerTask(task) {
    this.pendingComputerTask = {
      type: task.type,
      taskId: task.taskId,
      ...(task.request ? {
        request: { ...task.request },
        phrase: task.phrase,
      } : {}),
      createdAt: new Date().toISOString(),
    };
  }

  clearPendingComputerTask() {
    this.pendingComputerTask = null;
  }

  setInteractionMode(mode) {
    if (!INTERACTION_MODES.has(mode)) {
      throw new TypeError(`Unknown interaction mode: ${mode}`);
    }
    this.interactionMode = mode;
    if (mode !== "auto") {
      this.lastResolvedMode = mode;
    }
  }

  setResolvedInteractionMode(mode) {
    if (!RESOLVED_INTERACTION_MODES.has(mode)) {
      throw new TypeError(`Unknown resolved interaction mode: ${mode}`);
    }
    this.lastResolvedMode = mode;
  }

  resetConversation() {
    this.conversation = [];
    this.lastCodingTask = null;
    this.lastCodingResult = null;
    this.pendingProposal = null;
    this.pendingDesktopConfirmation = null;
    this.pendingComputerTask = null;
    this.lastComputerGoal = null;
    this.lastComputerResult = null;
    this.lastComputerActions = [];
    this.pendingCoderOverride = null;
    this.setState(NOVA_STATES.IDLE, "Ready");
  }

  snapshot() {
    return {
      state: this.state,
      statusMessage: this.statusMessage,
      updatedAt: this.updatedAt,
      activeProject: this.config.activeProject,
      interaction: {
        mode: this.interactionMode,
        resolvedMode: this.lastResolvedMode,
      },
      settings: {
        nova: { ...this.settings.nova },
        coder: { ...this.settings.coder },
        computer: { ...this.settings.computer },
      },
      pendingCoderOverride: this.pendingCoderOverride
        ? { ...this.pendingCoderOverride }
        : null,
      pendingDesktopConfirmation: this.pendingDesktopConfirmation
        ? {
            permission: this.pendingDesktopConfirmation.request.permission,
            tool: this.pendingDesktopConfirmation.request.tool,
            action: this.pendingDesktopConfirmation.request.action,
            phrase: this.pendingDesktopConfirmation.phrase,
          }
        : null,
      pendingComputerTask: this.pendingComputerTask
        ? {
            type: this.pendingComputerTask.type,
            taskId: this.pendingComputerTask.taskId,
            permission: this.pendingComputerTask.request?.permission || null,
            tool: this.pendingComputerTask.request?.tool || null,
            action: this.pendingComputerTask.request?.action || null,
            phrase: this.pendingComputerTask.phrase || null,
          }
        : null,
      conversation: this.conversation.map((item) => ({ ...item })),
      lastCodingTask: this.lastCodingTask,
      lastCodingResult: this.lastCodingResult,
      lastComputerGoal: this.lastComputerGoal,
      lastComputerResult: this.lastComputerResult,
      lastComputerActions: this.lastComputerActions.map((item) => ({ ...item })),
    };
  }
}

function initialSettings(config) {
  return {
    nova: {
      model: config.nova.defaultModel,
      reasoningEffort: config.nova.defaultReasoningEffort,
      mode: "Default",
    },
    coder: {
      model: config.coder.defaultModel,
      reasoningEffort: config.coder.defaultReasoningEffort,
      mode: "Default",
    },
    computer: {
      model: config.computer?.agent?.model || "gpt-5.6-terra",
      reasoningEffort: config.computer?.agent?.reasoningEffort || "medium",
      mode: "Default",
    },
  };
}
