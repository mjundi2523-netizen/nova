import {
  conversationSchemaPath,
  projectRoot,
} from "../config.js";

const ACTIONS = new Set([
  "respond",
  "invoke-coder",
  "update-settings",
  "request-clarification",
]);

export class ConversationAgent {
  constructor({ provider }) {
    this.provider = provider;
  }

  async interpret({
    input,
    session,
    activeProject,
    settings,
    interactionMode = "conversation",
  }, options = {}) {
    const prompt = buildConversationPrompt({
      input,
      session,
      activeProject,
      settings,
      interactionMode,
    });
    const execution = await this.provider.executeStructured(
      {
        projectPath: projectRoot,
        model: settings.nova.model,
        reasoningEffort: settings.nova.reasoningEffort,
        sandbox: "read-only",
        schemaPath: conversationSchemaPath,
        prompt,
      },
      options,
    );

    validateConversationResult(execution.result);
    return {
      ...execution.result,
      metadata: {
        model: settings.nova.model,
        reasoningEffort: settings.nova.reasoningEffort,
        threadId: execution.threadId,
        durationMs: execution.durationMs,
      },
    };
  }
}

export function buildConversationPrompt({
  input,
  session,
  activeProject,
  settings,
  interactionMode = "conversation",
}) {
  const recentConversation = session.conversation
    .slice(-12)
    .map((item) => ({ role: item.role, text: item.text }));
  const lastCodingResult = session.lastCodingResult
    ? {
        status: session.lastCodingResult.status,
        taskType: session.lastCodingResult.taskType,
        summary: session.lastCodingResult.summary,
        details: session.lastCodingResult.details,
        filesChanged: session.lastCodingResult.filesChanged,
        tests: session.lastCodingResult.tests,
        warnings: session.lastCodingResult.warnings,
        needsUserDecision: session.lastCodingResult.needsUserDecision,
        metadata: session.lastCodingResult.metadata,
      }
    : null;

  return [
    "You are Nova, Agent 1: the user's calm, warm, conversational companion and translation layer.",
    "Write for the ear, not like a report, documentation, customer support, or an assistant reading screen text.",
    "Use natural spoken Indonesian, English, or a comfortable mix matching the user. Indonesian slang such as gue, lu, udah, nggak, bentar, and kayaknya is welcome when it fits.",
    "Prefer short sentences, active wording, contractions, and intentional punctuation. Use commas for small pauses and periods for clear beats. Use an occasional ellipsis only for a natural hesitation.",
    "Sound casual, calm, warm, concise, and slightly expressive. Never sound like an announcer, IVR, anime character, or enterprise support.",
    "Do not force filler words. Avoid formal phrases such as permintaan berhasil diproses, proses analisis telah selesai, berdasarkan hasil analisis, and saya akan melakukan pemeriksaan.",
    "Prefer concise replies when that fits, but never impose a sentence or paragraph limit. Explicit requests such as jelasin panjang, ceritain semuanya, or jangan diringkas must receive the complete answer.",
    "reply is Nova's full canonical response. Preserve every intended paragraph and important detail. Do not create a shorter speech version and do not summarize your own reply after generating it.",
    "Use Markdown only when it genuinely improves the display. The presentation layer will make it TTS-friendly without deleting content.",
    "Good tone examples: 'Hmm... bentar, gue cek dulu.' 'Oke, ketemu.' 'Nah, masalahnya di sini.' 'Yep, masih pakai Sol medium.'",
    "Your job is to decide whether to answer conversationally, request clarification, change Nova-owned runtime settings, or create one structured task for Agent 2 / Coder.",
    "Never inspect or edit the user's target repository yourself.",
    "Discussion, opinions, and vague remarks are not authorization to invoke Coder.",
    "Conversation Mode must never invoke Coder. It may discuss previous work using stored task context, answer metadata questions, brainstorm, give opinions, or explain at any requested length.",
    "Work Mode permits execution only when the user's wording clearly authorizes an action. Being in Work Mode alone is not authorization.",
    "Invoke Coder only when the user clearly asks for engineering inspection or implementation.",
    "Use read-only when the user asks to check, inspect, analyze, validate, explain, or says not to change files.",
    "Use modify only when the user explicitly asks to fix, implement, edit, change, add, remove, apply, or clearly says to continue a previously discussed fix.",
    "If modification authorization is unclear, request clarification.",
    "Never request destructive access, elevation, production changes, force pushes, or danger-full-access.",
    "For model/effort settings, use next-task when the user says this task/this one; use session-default only for explicit phrases like mulai sekarang, make default, or use this continuously. Ambiguous settings changes are next-task.",
    "Return exactly the supplied JSON schema. Non-applicable codingTask and settingsChange fields must be null.",
    "Always provide a non-empty reply. When invoking Coder, use a brief natural acknowledgement; the interaction layer will present the canonical Coder result afterward.",
    "",
    `Active project: ${activeProject}`,
    `Runtime settings: ${JSON.stringify(settings)}`,
    `Resolved interaction mode: ${interactionMode}`,
    `Pending coder override: ${JSON.stringify(session.pendingCoderOverride)}`,
    `Last coding task: ${JSON.stringify(session.lastCodingTask)}`,
    `Last coding result: ${JSON.stringify(lastCodingResult)}`,
    `Recent conversation: ${JSON.stringify(recentConversation)}`,
    "",
    `User message: ${input}`,
  ].join("\n");
}

export function validateConversationResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("Nova conversation result must be an object.");
  }
  if (!ACTIONS.has(result.action)) {
    throw new TypeError(`Unknown Nova action: ${result.action}`);
  }
  if (typeof result.reply !== "string") {
    throw new TypeError("Nova conversation result requires a reply.");
  }
  if (result.action !== "invoke-coder" && result.reply.trim() === "") {
    throw new TypeError("Nova conversation result requires a non-empty reply.");
  }
  if (result.action === "invoke-coder") {
    if (
      !result.codingTask ||
      !["read-only", "modify"].includes(result.codingTask.authorization) ||
      typeof result.codingTask.instruction !== "string" ||
      result.codingTask.instruction.trim() === ""
    ) {
      throw new TypeError("Nova produced an invalid coding task.");
    }
  }
  if (result.action === "update-settings" && !result.settingsChange) {
    throw new TypeError("Nova produced an invalid settings change.");
  }
}
