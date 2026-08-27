import { computerStepSchemaPath, projectRoot } from "../config.js";
import { validateDesktopRequest } from "../tools/router.js";

const STATUSES = new Set(["act", "done", "needs-user", "blocked"]);

export class ComputerAgent {
  constructor({ provider, model, reasoningEffort }) {
    this.provider = provider;
    this.model = model;
    this.reasoningEffort = reasoningEffort;
  }

  async nextStep({ goal, observation, history = [], step, maxSteps, settings = null }, options = {}) {
    const model = settings?.model || this.model;
    const reasoningEffort = settings?.reasoningEffort || this.reasoningEffort;
    const execution = await this.provider.executeStructuredWithImages({
      projectPath: projectRoot,
      model,
      reasoningEffort,
      sandbox: "read-only",
      schemaPath: computerStepSchemaPath,
      prompt: buildComputerStepPrompt({ goal, observation, history, step, maxSteps }),
      images: [observation.screenshot.path],
      timeoutMs: options.timeoutMs,
    }, options);
    const result = validateComputerStepResult(execution.result);
    return {
      ...result,
      metadata: {
        model,
        reasoningEffort,
        threadId: execution.threadId,
        durationMs: execution.durationMs,
      },
    };
  }
}

export function buildComputerStepPrompt({ goal, observation, history, step, maxSteps }) {
  const safeObservation = {
    screenshot: {
      width: observation.screenshot.width,
      height: observation.screenshot.height,
      left: observation.screenshot.left,
      top: observation.screenshot.top,
      capturedAt: observation.screenshot.capturedAt,
    },
    display: observation.display,
    cursor: observation.cursor,
    activeWindow: observation.uia?.activeWindow || null,
    uiElements: (observation.uia?.controls || []).slice(0, 80),
    lastAction: observation.lastAction || null,
    lastResult: observation.lastResult || null,
  };
  return [
    "You are Nova Computer Agent, the visual step planner for a local Windows computer-use loop.",
    "The attached image is the current real Windows screenshot. Use it together with the bounded UI Automation context below.",
    "Return exactly ONE next structured action, or declare done, needs-user, or blocked. Do not return a multi-action plan and do not reveal chain-of-thought.",
    "Use status=done only when the current observation shows the user's goal is satisfied. For inspection-only goals, answer what is visible in message and use no action.",
    "Use status=needs-user when a required choice is ambiguous. Use status=blocked when the target is unavailable or Windows security boundaries prevent progress.",
    "Capability priority: deterministic native tool, then structured browser API, then browser DOM or Windows UI Automation, then keyboard shortcut, then vision-guided mouse coordinates.",
    "Never generate PowerShell, shell commands, scripts, or unsupported tool actions.",
    "Never bypass UAC, secure desktop, lock screens, credential prompts, or OS security boundaries.",
    "The controller enforces permissions per action. system.shutdown, system.restart, and filesystem.delete are destructive. uia.set_value is write. Other listed inspection, pointer, normal UI, launch, keyboard, and media actions are safe.",
    "Preserve explicitly dictated text exactly, especially after phrases such as 'ketik persis'. Do not put passwords, API keys, tokens, or other secrets in message fields.",
    "For UI Automation actions, provide at least one selector among name, automationId, and controlType. Prefer exact stable selectors. Use set_value only for non-password editable controls.",
    "Mouse coordinates are Windows virtual-desktop coordinates. Screenshot pixel (0,0) corresponds to screenshot left/top; add that origin when selecting coordinates.",
    "Use browser.open_url for direct navigation and known search-result URLs. Use browser.list_tabs/get_active_tab/find_tabs/activate_tab/close_tab/close_tabs/reload/back/forward for tab operations; never emulate those with Ctrl+W, tab-bar clicks, or screenshots when the deterministic browser tool is available.",
    "Nova's localhost browser UI and serving runtime are protected control surfaces. Never close, replace, navigate away, or click a close control for Nova unless the goal explicitly asks to stop or close Nova itself.",
    "For every irrelevant request field return null. toolRequest must be null unless status=act. expectedObservation must briefly state what should visibly change after the action.",
    "Use concise natural Indonesian for message unless the user used another language.",
    "Return exactly the supplied JSON schema.",
    "",
    `Goal: ${goal}`,
    `Step: ${step} / ${maxSteps}`,
    `Observation: ${JSON.stringify(safeObservation)}`,
    `Recent safe action history: ${JSON.stringify(history.slice(-8))}`,
  ].join("\n");
}

export function validateComputerStepResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("Computer Agent result must be an object.");
  }
  if (!STATUSES.has(result.status)) {
    throw new TypeError(`Unknown Computer Agent status: ${result.status}`);
  }
  if (typeof result.message !== "string") {
    throw new TypeError("Computer Agent result requires a message string.");
  }
  if (result.status === "act") {
    if (!result.toolRequest || typeof result.toolRequest !== "object" || Array.isArray(result.toolRequest)) {
      throw new TypeError("Computer Agent act result requires one tool request.");
    }
    if (typeof result.expectedObservation !== "string" || result.expectedObservation.trim() === "") {
      throw new TypeError("Computer Agent act result requires an expected observation.");
    }
    return {
      status: "act",
      toolRequest: validateDesktopRequest(compactRequest(result.toolRequest)),
      expectedObservation: result.expectedObservation.trim(),
      message: result.message,
    };
  }
  if (result.toolRequest !== null || result.expectedObservation !== null) {
    throw new TypeError(`Computer Agent ${result.status} result cannot include an action.`);
  }
  if (["needs-user", "blocked"].includes(result.status) && result.message.trim() === "") {
    throw new TypeError(`Computer Agent ${result.status} result requires a message.`);
  }
  return {
    status: result.status,
    toolRequest: null,
    expectedObservation: null,
    message: result.message.trim(),
  };
}

function compactRequest(request) {
  return Object.fromEntries(
    Object.entries(request).filter(([, value]) => value !== null),
  );
}
