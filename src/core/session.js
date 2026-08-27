export const NOVA_STATES = Object.freeze({
  IDLE: "IDLE",
  LISTENING: "LISTENING",
  THINKING: "THINKING",
  DESKTOP_WORKING: "DESKTOP_WORKING",
  WAITING_FOR_USER: "WAITING_FOR_USER",
  CODER_WORKING: "CODER_WORKING",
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
    const source = this.config[agent];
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
      conversation: this.conversation.map((item) => ({ ...item })),
      lastCodingTask: this.lastCodingTask,
      lastCodingResult: this.lastCodingResult,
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
  };
}
