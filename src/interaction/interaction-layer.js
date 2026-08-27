const INTERACTION_MODES = new Set(["auto", "conversation", "work"]);

const CONVERSATION_INTENT = [
  /\bmenurut\s+(?:lu|kamu)\b/iu,
  /\b(?:apa\s+)?pendapat(?:\s+lu|\s+kamu)?\b/iu,
  /\b(?:riskan|aman|bagus|masuk akal)\s+(?:nggak|gak|tidak)\b/iu,
  /\b(?:jelasin|jelaskan|ceritain|ceritakan)\s+(?:panjang|lengkap|semuanya)\b/iu,
  /\b(?:jangan|nggak usah|gak usah)\s+diringkas\b/iu,
  /\b(?:hasil\s+)?coder\s+tadi\b/iu,
  /\b(?:model|effort)\s+apa\s+yang\s+(?:dipakai|dipake|digunakan)\b/iu,
  /\b(?:kenapa|mengapa|gimana|bagaimana|apa)\b.*\?\s*$/iu,
];

const WORK_INTENT = [
  /\b(?:suruh|minta)\s+coder\b/iu,
  /\b(?:fix|perbaiki|ubah|edit|modify|implement|refactor|tambahkan|tambah|hapus|remove|apply)\b/iu,
  /\b(?:lanjutkan|lanjutin|continue)\b.*\b(?:task|fix|kerjaan|yang tadi)\b/iu,
  /\b(?:buka|open|jalankan|run|test|tes|klik|click|ketik|type|launch)\b/iu,
  /\b(?:cek|periksa|inspect|investigate|analisis|analyze|audit)\b/iu,
];

export class InteractionLayer {
  constructor({
    core,
    session,
    desktopControl = null,
    desktopAgent = null,
    computerController = null,
    sessionId = null,
  }) {
    this.core = core;
    this.session = session;
    this.desktopControl = desktopControl;
    this.desktopAgent = desktopAgent;
    this.computerController = computerController;
    this.sessionId = sessionId;
    this.busy = false;
  }

  async handleInput({ text, coderOverride = null }) {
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
    try {
      const modeCommand = parseModeCommand(input);
      if (modeCommand) {
        return this.applyModeCommand(input, modeCommand);
      }

      if (this.computerController) {
        const pendingComputerResult = await this.computerController.handlePendingInput(
          input,
          this.session,
          this.sessionId,
        );
        if (pendingComputerResult) return pendingComputerResult;
      }

      if (this.desktopControl) {
        const desktopResult = await this.desktopControl.handleInput(input, this.session);
        if (desktopResult) return desktopResult;
      }

      if (
        this.desktopControl &&
        this.desktopAgent &&
        this.session.interactionMode !== "conversation"
      ) {
        let desktopIntent = null;
        try {
          desktopIntent = await this.desktopAgent.interpret({
            input,
            session: this.session,
          });
        } catch (error) {
          console.warn(`[Nova] Desktop Agent unavailable: ${error.message}`);
        }
        if (desktopIntent?.route === "invoke-desktop") {
          return this.desktopControl.handleRequest(
            desktopIntent.request,
            this.session,
            {
              input,
              agentMetadata: desktopIntent.metadata,
            },
          );
        }
        if (desktopIntent?.route === "invoke-computer" && this.computerController) {
          return this.computerController.start({
            goal: desktopIntent.computerGoal,
            session: this.session,
            sessionId: this.sessionId,
            routeMetadata: desktopIntent.metadata,
          });
        }
        if (desktopIntent?.route === "request-clarification") {
          return this.desktopClarification(input, desktopIntent);
        }
      }

      const resolvedMode = resolveInteractionMode(
        input,
        this.session.interactionMode,
      );
      this.session.setResolvedInteractionMode(resolvedMode);

      const canonical = await this.core.handleInput({
        text: input,
        coderOverride,
        interactionMode: resolvedMode,
      });
      const presentation = presentCanonicalResponse(canonical, resolvedMode);
      const metadata = {
        action: canonical.action,
        interaction: {
          mode: this.session.interactionMode,
          resolvedMode,
        },
        ...canonical.metadata,
      };
      this.session.record(
        "nova",
        presentation.displayText,
        metadata,
        presentation.spokenText,
      );

      return {
        mode: resolvedMode,
        interactionMode: this.session.interactionMode,
        displayContent: presentation.displayContent,
        spokenText: presentation.spokenText,
        shouldSpeak: presentation.shouldSpeak,
        canonicalResponse: canonical.canonicalResponse,
        reply: presentation.displayText,
        action: canonical.action,
        codingResult: canonical.codingResult,
        session: this.session.snapshot(),
      };
    } finally {
      this.busy = false;
    }
  }

  updateMode(mode) {
    if (!INTERACTION_MODES.has(mode)) {
      const error = new TypeError(`Unknown interaction mode: ${mode}`);
      error.statusCode = 400;
      throw error;
    }
    this.session.setInteractionMode(mode);
    return this.session.snapshot();
  }

  desktopClarification(input, desktopIntent) {
    const reply = desktopIntent.reply.trim();
    this.session.record("user", input);
    this.session.setResolvedInteractionMode("work");
    this.session.setState("WAITING_FOR_USER", "Waiting for desktop clarification");
    const metadata = {
      action: "request-desktop-clarification",
      interaction: {
        mode: this.session.interactionMode,
        resolvedMode: "work",
      },
      desktop: {
        status: "clarification-required",
        request: null,
        error: null,
      },
      nova: null,
      desktopAgent: desktopIntent.metadata,
      coder: null,
    };
    this.session.record("nova", reply, metadata, reply);
    return {
      mode: "work",
      interactionMode: this.session.interactionMode,
      displayContent: { type: "desktop-result", text: reply },
      spokenText: reply,
      shouldSpeak: true,
      canonicalResponse: { type: "text", text: reply },
      reply,
      action: "request-desktop-clarification",
      codingResult: null,
      desktopResult: {
        ok: false,
        status: "clarification-required",
        request: null,
      },
      session: this.session.snapshot(),
    };
  }

  applyModeCommand(input, mode) {
    this.session.record("user", input);
    this.session.setInteractionMode(mode);
    const resolvedMode = mode === "work" ? "work" : "conversation";
    this.session.setResolvedInteractionMode(resolvedMode);
    const reply = modeChangeReply(mode);
    this.session.record("nova", reply, {
      action: "update-interaction-mode",
      interaction: { mode, resolvedMode },
      nova: null,
      coder: null,
    }, reply);
    return {
      mode: resolvedMode,
      interactionMode: mode,
      displayContent: { type: "text", text: reply },
      spokenText: reply,
      shouldSpeak: true,
      canonicalResponse: { type: "text", text: reply },
      reply,
      action: "update-interaction-mode",
      codingResult: null,
      session: this.session.snapshot(),
    };
  }
}

export function resolveInteractionMode(input, preference = "auto") {
  if (preference === "conversation" || preference === "work") {
    return preference;
  }
  const value = String(input || "").trim();
  if (CONVERSATION_INTENT.some((pattern) => pattern.test(value))) {
    return "conversation";
  }
  if (WORK_INTENT.some((pattern) => pattern.test(value))) {
    return "work";
  }
  return "conversation";
}

export function parseModeCommand(input) {
  const value = String(input || "")
    .trim()
    .replace(/^nova[,.]?\s*/iu, "")
    .replace(/[.!]+$/u, "")
    .trim();

  if (/^(?:balik|kembali|switch)\s+(?:ke\s+)?auto(?:\s+mode)?$/iu.test(value) ||
      /^(?:mode\s+auto|auto\s+mode)$/iu.test(value)) {
    return "auto";
  }
  if (/^(?:masuk|pindah|switch)\s+(?:ke\s+)?conversation\s+mode$/iu.test(value) ||
      /^conversation\s+mode$/iu.test(value) ||
      /^ngobrol\s+aja(?:\s+dulu)?$/iu.test(value)) {
    return "conversation";
  }
  if (/^(?:masuk|pindah|switch)\s+(?:ke\s+)?work\s+mode$/iu.test(value) ||
      /^work\s+mode$/iu.test(value) ||
      /^(?:sekarang\s+)?fokus\s+kerja$/iu.test(value)) {
    return "work";
  }
  return null;
}

export function presentCanonicalResponse(canonical, mode) {
  if (canonical.codingResult) {
    const displayText = formatWorkDisplay(canonical.codingResult);
    const spokenText = summarizeWorkSpeech(canonical.codingResult);
    return {
      displayText,
      spokenText,
      shouldSpeak: true,
      displayContent: {
        type: "work-result",
        text: displayText,
        technicalResult: canonical.codingResult,
      },
    };
  }

  const text = String(canonical.reply || "").trim();
  return {
    displayText: text,
    spokenText: text,
    shouldSpeak: Boolean(text),
    displayContent: { type: mode === "work" ? "work-message" : "text", text },
  };
}

export function formatWorkDisplay(result) {
  const sections = [withEnding(result.summary.trim())];
  appendList(sections, "Details", result.details);
  appendList(sections, "Files changed", result.filesChanged);
  appendList(
    sections,
    "Tests",
    result.tests.map((test) => `${test.command}: ${test.result}`),
  );
  appendList(sections, "Warnings", result.warnings);
  if (result.needsUserDecision) {
    sections.push("Decision needed\n- Nova needs your decision before continuing.");
  }
  return sections.join("\n\n");
}

export function summarizeWorkSpeech(result) {
  const parts = [];
  if (result.status === "failed") {
    parts.push("Coder-nya belum berhasil ngerjain ini.");
  } else if (result.status === "blocked") {
    parts.push("Coder-nya berhenti dulu.");
  } else {
    parts.push("Coder-nya udah selesai.");
  }

  parts.push(withEnding(result.summary.trim()));

  let changeResult = "";
  if (result.metadata?.authorization === "read-only") {
    changeResult = "Belum ada file yang gue ubah";
  } else if (result.filesChanged.length > 0) {
    changeResult = `${spokenNumber(result.filesChanged.length)} file berubah`;
  }

  let testResult = "";
  if (result.tests.length > 0) {
    const passed = result.tests.filter((test) =>
      /pass|lolos|success|ok/i.test(test.result),
    ).length;
    testResult = passed === result.tests.length
      ? "test-nya lolos"
      : "ada test yang belum lolos";
  }

  if (changeResult && testResult) {
    parts.push(`${changeResult}, dan ${testResult}.`);
  } else if (changeResult || testResult) {
    parts.push(withEnding(changeResult || capitalizeFirst(testResult)));
  }

  if (result.needsUserDecision) {
    parts.push("Gue butuh keputusan lu sebelum lanjut.");
  } else if (result.warnings.length > 0) {
    parts.push(`Catatan pentingnya, ${withEnding(lowercaseFirst(result.warnings[0]))}`);
  }

  return parts.join(" ");
}

function appendList(sections, heading, values) {
  if (!Array.isArray(values) || values.length === 0) return;
  sections.push(`${heading}\n${values.map((value) => `- ${value}`).join("\n")}`);
}

function modeChangeReply(mode) {
  return {
    auto: "Oke, balik ke Auto. Gue tentuin mode dari intent lu.",
    conversation: "Sip, Conversation Mode. Kita ngobrol aja dulu.",
    work: "Oke, Work Mode. Gue fokus ke eksekusi task.",
  }[mode];
}

function withEnding(text) {
  if (!text || /[.!?…]$/u.test(text)) return text;
  return `${text}.`;
}

function spokenNumber(value) {
  return ["Nol", "Satu", "Dua", "Tiga", "Empat", "Lima"][value] || String(value);
}

function capitalizeFirst(value) {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function lowercaseFirst(value) {
  return value ? value[0].toLowerCase() + value.slice(1) : value;
}
