import { createHash, randomUUID } from "node:crypto";

import { isConfirmationCancellation, normalizeConfirmation } from "../tools/intent.js";
import { describeDesktopAction } from "../tools/router.js";

const CANCEL_PATTERN = /^(?:nova[,.]?\s*)?(?:stop|berhenti|batal|batalkan|cancel(?:\s+task)?)\s*[.!]?$/iu;

export class ComputerController {
  constructor({
    agent,
    router,
    screen,
    uia,
    auditLog = null,
    maxSteps = 25,
    timeoutMs = 300_000,
    maxRepeatedActions = 3,
    actionSettleMs = 350,
    now = () => Date.now(),
    createId = () => randomUUID(),
  }) {
    this.agent = agent;
    this.router = router;
    this.screen = screen;
    this.uia = uia;
    this.auditLog = auditLog;
    this.maxSteps = maxSteps;
    this.timeoutMs = timeoutMs;
    this.maxRepeatedActions = maxRepeatedActions;
    this.actionSettleMs = actionSettleMs;
    this.now = now;
    this.createId = createId;
    this.tasks = new Map();
    this.states = new Map();
  }

  snapshot(sessionId) {
    return this.states.get(sessionId) || {
      state: "ready",
      step: 0,
      maxSteps: this.maxSteps,
      action: null,
      lastAction: null,
      goal: null,
      taskId: null,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  isActive(sessionId) {
    return this.tasks.has(sessionId);
  }

  async start({ goal, session, sessionId, routeMetadata = null }) {
    if (this.tasks.has(sessionId)) {
      const error = new Error("A Computer Agent task is already active in this chat.");
      error.statusCode = 409;
      throw error;
    }
    const task = {
      id: this.createId(),
      sessionId,
      goal: String(goal).trim(),
      startedAt: this.now(),
      deadline: this.now() + this.timeoutMs,
      step: 0,
      history: [],
      observation: null,
      cancelled: false,
      pending: null,
      lastSignature: null,
      repeatedActions: 0,
      planningFailures: 0,
      tabCloseLimit: requestedTabCloseLimit(goal),
      completedTabCloseActions: 0,
      timings: {
        intentMs: roundedTiming(routeMetadata?.durationMs),
        agentReasoningMs: 0,
        screenCaptureMs: 0,
        visionReasoningMs: 0,
        toolMs: 0,
        verificationMs: 0,
      },
      routeMetadata,
      session,
      abortController: new AbortController(),
    };
    this.tasks.set(sessionId, task);
    session.record("user", task.goal);
    session.setResolvedInteractionMode("work");
    session.lastComputerGoal = task.goal;
    session.lastComputerResult = null;
    session.lastComputerActions = [];
    session.setState("COMPUTER_WORKING", "Computer Agent is seeing the screen");
    await this.auditLog?.writeComputer("task-started", {
      taskId: task.id,
      goalLength: task.goal.length,
      goalHash: traceHash(task.goal),
      intentMs: task.timings.intentMs,
    });
    return this.run(task);
  }

  async handlePendingInput(input, session, sessionId) {
    const task = this.tasks.get(sessionId);
    if (!task?.pending) return null;
    if (CANCEL_PATTERN.test(input) || isConfirmationCancellation(input)) {
      session.record("user", input);
      return this.cancel(sessionId, { reply: true });
    }
    if (task.pending.type === "confirmation") {
      if (normalizeConfirmation(input) !== task.pending.phrase) {
        if (/^(?:iya|ya|yes|yakin|lanjut)$/iu.test(normalizeConfirmation(input))) {
          session.record("user", input);
          return this.respond(task, `Gue butuh konfirmasi spesifik. Bilang persis: “${task.pending.phrase}”.`, "confirmation-required");
        }
        await this.finish(task, "cancelled", "Task tadi gue batalin karena konfirmasi spesifiknya nggak diberikan.");
        return null;
      }
      session.record("user", input);
      const pending = task.pending;
      task.pending = null;
      session.clearPendingComputerTask();
      session.setState("COMPUTER_WORKING", "Confirmed computer action is running");
      const toolStartedAt = this.now();
      const execution = await this.router.execute(pending.request, {
        confirmed: true,
        explicitIntent: true,
      });
      task.timings.toolMs += roundedTiming(
        execution.timings?.toolMs ?? (this.now() - toolStartedAt),
      );
      await this.afterExecution(task, pending.request, execution, pending.expectedObservation);
      return this.run(task);
    }
    session.record("user", input);
    task.history.push({ userClarification: String(input).slice(0, 500) });
    task.pending = null;
    session.clearPendingComputerTask();
    session.setState("COMPUTER_WORKING", "Computer Agent is continuing");
    return this.run(task);
  }

  async cancel(sessionId, { reply = false } = {}) {
    const task = this.tasks.get(sessionId);
    if (!task) return reply ? null : { cancelled: false };
    task.cancelled = true;
    task.abortController.abort();
    if (task.pending) return this.finish(task, "cancelled", "Oke, task computer-nya gue stop. Nggak ada aksi berikutnya yang dijalankan.");
    this.setState(task, "cancelling", { action: "Stopping after the current action" });
    return reply ? this.waitForCancellation(task) : { cancelled: true, taskId: task.id };
  }

  async waitForCancellation(task) {
    while (this.tasks.has(task.sessionId)) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return this.respond(task, "Oke, task computer-nya gue stop. Nggak ada aksi berikutnya yang dijalankan.", "cancelled");
  }

  async run(task) {
    try {
      while (this.tasks.has(task.sessionId)) {
        if (task.cancelled) return this.finish(task, "cancelled", "Oke, task computer-nya gue stop. Nggak ada aksi berikutnya yang dijalankan.");
        if (this.now() >= task.deadline) return this.finish(task, "blocked", "Gue stop karena batas waktu task computer sudah tercapai.");
        if (task.step >= this.maxSteps) return this.finish(task, "blocked", `Gue stop setelah ${this.maxSteps} langkah karena targetnya belum terverifikasi selesai.`);

        if (!task.observation) task.observation = await this.perceive(task, "seeing");
        let next;
        try {
          next = await this.agent.nextStep({
            goal: task.goal,
            observation: task.observation,
            history: task.history,
            step: task.step + 1,
            maxSteps: this.maxSteps,
            settings: task.session.settings.computer,
          }, {
            signal: task.abortController.signal,
            timeoutMs: Math.max(1_000, task.deadline - this.now()),
          });
          task.planningFailures = 0;
          const reasoningMs = roundedTiming(next.metadata?.durationMs);
          task.timings.agentReasoningMs += reasoningMs;
          task.timings.visionReasoningMs += reasoningMs;
        } catch (error) {
          task.planningFailures += 1;
          if (task.planningFailures > 2) {
            return this.finish(task, "blocked", `Gue stop karena Computer Agent berulang kali menghasilkan aksi yang tidak valid: ${error.message}`);
          }
          task.history.push({
            plannerValidationError: String(error.message).slice(0, 240),
            correction: "Return one request with only fields allowed by its tool.action; every irrelevant schema field must be null.",
          });
          task.history = task.history.slice(-12);
          continue;
        }
        if (task.cancelled) continue;
        await this.auditDecision(task, next);
        if (next.status === "done") return this.finish(task, "done", next.message || "Udah.", next.metadata);
        if (next.status === "blocked") return this.finish(task, "blocked", next.message, next.metadata);
        if (next.status === "needs-user") {
          task.pending = { type: "clarification" };
          task.session.setPendingComputerTask({ type: "clarification", taskId: task.id });
          this.setState(task, "waiting-for-user", { action: next.message });
          await this.releaseObservation(task);
          await this.auditLog?.writeComputer("task-paused", { taskId: task.id, outcome: "needs-user" });
          return this.respond(task, next.message, "needs-user", next.metadata);
        }

        const request = next.toolRequest;
        if (isTabCloseShortcut(request)
          && task.tabCloseLimit !== null
          && task.completedTabCloseActions >= task.tabCloseLimit) {
          await this.auditLog?.writeComputer("guard-blocked", {
            taskId: task.id,
            step: task.step + 1,
            action: `${request.tool}.${request.action}`,
            outcome: "blocked",
            guard: "requested-tab-close-limit",
            closeLimit: task.tabCloseLimit,
            closeActions: task.completedTabCloseActions,
            ...auditActionDetails(request),
            ...auditWindowDetails(task.observation, "before"),
          });
          return this.finish(task, "blocked", `Gue stop karena batas ${task.tabCloseLimit} aksi tutup tab yang lu minta sudah tercapai. Gue nggak kirim Ctrl+W tambahan.`, next.metadata);
        }
        if (isProtectedNovaClose(request, task.observation, task.goal)) {
          await this.auditLog?.writeComputer("guard-blocked", {
            taskId: task.id,
            step: task.step + 1,
            action: `${request.tool}.${request.action}`,
            outcome: "blocked",
            guard: "protect-nova-control-tab",
            ...auditActionDetails(request),
            ...auditWindowDetails(task.observation, "before"),
          });
          return this.finish(task, "blocked", "Gue stop sebelum menjalankan aksi penutup karena tab Nova sedang aktif. Tab kontrol localhost tidak ikut gue tutup.", next.metadata);
        }
        const signature = actionSignature(request);
        if (signature === task.lastSignature) task.repeatedActions += 1;
        else task.repeatedActions = 1;
        task.lastSignature = signature;
        if (task.repeatedActions > this.maxRepeatedActions) {
          return this.finish(task, "blocked", "Gue stop karena aksi yang sama terus berulang tanpa kemajuan yang terverifikasi.", next.metadata);
        }

        task.step += 1;
        this.setState(task, "acting", {
          step: task.step,
          action: describeDesktopAction(request, { progressive: true }),
        });
        let execution;
        const toolStartedAt = this.now();
        try {
          execution = await this.router.execute(request, { explicitIntent: true });
        } catch (error) {
          execution = {
            ok: false,
            status: "failed",
            request,
            error: { code: error.code || "execution_error", message: error.message },
          };
        }
        task.timings.toolMs += roundedTiming(
          execution.timings?.toolMs ?? (this.now() - toolStartedAt),
        );
        if (execution.status === "confirmation-required") {
          task.pending = {
            type: "confirmation",
            request: execution.request,
            phrase: execution.confirmationPhrase,
            expectedObservation: next.expectedObservation,
          };
          task.session.setPendingComputerTask({
            type: "confirmation",
            taskId: task.id,
            request: execution.request,
            phrase: execution.confirmationPhrase,
          });
          this.setState(task, "waiting-for-confirmation", {
            step: task.step,
            action: describeDesktopAction(request),
          });
          await this.releaseObservation(task);
          await this.auditLog?.writeComputer("task-paused", { taskId: task.id, step: task.step, action: `${request.tool}.${request.action}`, outcome: "confirmation-required" });
          return this.respond(task, `Aksi berikutnya ${request.permission}. Gue belum jalanin. Kalau yakin, bilang persis: “${execution.confirmationPhrase}”.`, "confirmation-required", next.metadata);
        }
        await this.afterExecution(task, request, execution, next.expectedObservation);
      }
      return this.respond(task, "Task computer sudah berhenti.", "cancelled");
    } catch (error) {
      return this.finish(task, "blocked", `Gue harus berhenti: ${error.message}`);
    }
  }

  async afterExecution(task, request, execution, expectedObservation) {
    await this.auditLog?.writeComputer("step", {
      taskId: task.id,
      step: task.step,
      action: `${request.tool}.${request.action}`,
      outcome: execution.status,
    });
    if (execution.status === "completed" && isTabCloseShortcut(request)) {
      task.completedTabCloseActions += 1;
    }
    const previous = task.observation;
    const verificationStartedAt = this.now();
    this.setState(task, "verifying", {
      step: task.step,
      action: `Verifying: ${expectedObservation}`,
      lastAction: describeDesktopAction(request),
    });
    if (this.actionSettleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.actionSettleMs));
    }
    task.observation = await this.perceive(task, "verifying", {
      lastAction: safeAction(request, execution.status),
      lastResult: safeResult(execution),
    });
    task.timings.verificationMs += roundedTiming(this.now() - verificationStartedAt);
    if (previous?.screenshot?.path && previous.screenshot.path !== task.observation.screenshot.path) {
      await this.screen.remove(previous.screenshot.path);
    }
    const actionTrace = {
      ...safeAction(request, execution.status),
      expectedLength: typeof expectedObservation === "string" ? expectedObservation.length : 0,
      expectedHash: traceHash(expectedObservation),
      beforeWindow: sessionWindowDetails(previous),
      afterWindow: sessionWindowDetails(task.observation),
    };
    task.session.lastComputerActions.push(actionTrace);
    task.session.lastComputerActions = task.session.lastComputerActions.slice(-20);
    const beforeWindow = auditWindowDetails(previous, "before");
    const afterWindow = auditWindowDetails(task.observation, "after");
    await this.auditLog?.writeComputer("verification", {
      taskId: task.id,
      step: task.step,
      action: `${request.tool}.${request.action}`,
      outcome: execution.status,
      errorCode: execution.error?.code,
      ...beforeWindow,
      ...afterWindow,
      windowChanged: beforeWindow.beforeProcess !== afterWindow.afterProcess
        || beforeWindow.beforeTitleHash !== afterWindow.afterTitleHash,
      controlCount: Array.isArray(task.observation.uia?.controls) ? task.observation.uia.controls.length : 0,
    });
    task.history.push({
      step: task.step,
      action: safeAction(request, execution.status),
      expectedObservation,
      result: safeResult(execution),
      activeWindow: task.observation.uia?.activeWindow?.name || null,
    });
    task.history = task.history.slice(-12);
  }

  async auditDecision(task, next) {
    const request = next.toolRequest;
    await this.auditLog?.writeComputer("decision", {
      taskId: task.id,
      step: next.status === "act" ? task.step + 1 : task.step,
      outcome: next.status,
      action: request ? `${request.tool}.${request.action}` : undefined,
      permission: request?.permission,
      expectedLength: typeof next.expectedObservation === "string" ? next.expectedObservation.length : 0,
      expectedHash: traceHash(next.expectedObservation),
      durationMs: Number.isInteger(next.metadata?.durationMs) ? next.metadata.durationMs : undefined,
      ...auditActionDetails(request),
      ...auditWindowDetails(task.observation, "before"),
    });
  }

  async perceive(task, state, additions = {}) {
    this.setState(task, state, { step: task.step, action: state === "verifying" ? this.snapshot(task.sessionId).action : "Capturing active window" });
    const captureStartedAt = this.now();
    const screenshot = await this.screen.execute("capture_active_window", {});
    task.timings.screenCaptureMs += roundedTiming(this.now() - captureStartedAt);
    const [display, cursor, uia] = await Promise.all([
      this.screen.execute("get_display_info", {}),
      this.screen.execute("get_cursor_position", {}),
      this.uia.execute("inspect_active_window", { maxResults: 80 }).catch((error) => ({ activeWindow: null, controls: [], error: error.code || "uia_unavailable" })),
    ]);
    return { screenshot, display, cursor, uia, ...additions };
  }

  async releaseObservation(task) {
    if (task.observation?.screenshot?.path) await this.screen.remove(task.observation.screenshot.path);
    task.observation = null;
  }

  async finish(task, status, message, agentMetadata = null) {
    if (!this.tasks.has(task.sessionId) && status !== "cancelled") {
      return this.respond(task, message, status, agentMetadata);
    }
    await this.releaseObservation(task);
    this.tasks.delete(task.sessionId);
    task.pending = null;
    task.session.clearPendingComputerTask();
    const performance = {
      ...task.timings,
      totalMs: roundedTiming(this.now() - task.startedAt),
    };
    task.session.lastComputerResult = {
      status,
      message,
      steps: task.step,
      performance,
      completedAt: new Date(this.now()).toISOString(),
    };
    task.session.setState("IDLE", "Ready");
    this.setState(task, status, { action: null, lastAction: this.snapshot(task.sessionId).lastAction });
    await this.auditLog?.writeComputer(status === "done" ? "task-completed" : status === "cancelled" ? "task-cancelled" : "task-blocked", {
      taskId: task.id,
      step: task.step,
      outcome: status,
      ...performance,
    });
    return this.respond(task, message, status, agentMetadata);
  }

  respond(task, reply, status, agentMetadata = null) {
    const metadata = {
      action: "invoke-computer",
      interaction: { mode: task.session.interactionMode, resolvedMode: "work" },
      desktop: null,
      desktopAgent: task.routeMetadata,
      computerAgent: agentMetadata,
      computer: { status, taskId: task.id, steps: task.step },
      nova: null,
      coder: null,
    };
    const last = task.session.conversation.at(-1);
    if (last?.role !== "nova" || last.text !== reply) task.session.record("nova", reply, metadata, reply);
    return {
      mode: "work",
      interactionMode: task.session.interactionMode,
      displayContent: { type: "computer-result", text: reply },
      spokenText: reply,
      shouldSpeak: true,
      canonicalResponse: { type: "text", text: reply },
      reply,
      action: "invoke-computer",
      codingResult: null,
      computerResult: { status, taskId: task.id, steps: task.step },
      session: task.session.snapshot(),
    };
  }

  setState(task, state, changes = {}) {
    const previous = this.snapshot(task.sessionId);
    this.states.set(task.sessionId, {
      ...previous,
      state,
      step: changes.step ?? task.step,
      maxSteps: this.maxSteps,
      action: changes.action === undefined ? previous.action : changes.action,
      lastAction: changes.lastAction === undefined ? previous.lastAction : changes.lastAction,
      goal: task.goal,
      taskId: task.id,
      updatedAt: new Date(this.now()).toISOString(),
    });
  }
}

export function isComputerCancelCommand(input) {
  return CANCEL_PATTERN.test(String(input || "").trim());
}

function actionSignature(request) {
  return JSON.stringify(request, Object.keys(request).sort());
}

function safeAction(request, outcome) {
  const action = { tool: request.tool, action: request.action, permission: request.permission, outcome };
  if (request.target) action.target = request.target;
  if (request.name) action.name = request.name;
  if (request.controlType) action.controlType = request.controlType;
  if (request.keys) action.keys = [...request.keys];
  if (request.x !== undefined) action.x = request.x;
  if (request.y !== undefined) action.y = request.y;
  if (request.toX !== undefined) action.toX = request.toX;
  if (request.toY !== undefined) action.toY = request.toY;
  if (request.delta !== undefined) action.delta = request.delta;
  if (request.button) action.button = request.button;
  if (request.automationId) action.automationId = request.automationId;
  if (request.text !== undefined || request.value !== undefined) action.length = (request.text ?? request.value).length;
  if (request.url) action.host = new URL(request.url).hostname;
  if (request.hostname) action.hostname = request.hostname;
  if (request.tabId) action.tabId = request.tabId;
  if (request.active) action.active = true;
  if (request.limit) action.limit = request.limit;
  if (request.title) {
    action.titleLength = request.title.length;
    action.titleHash = traceHash(request.title);
  }
  return action;
}

function auditActionDetails(request) {
  if (!request) return {};
  const details = {};
  if (request.keys) details.keys = request.keys.join("+");
  if (request.target) details.target = String(request.target);
  if (request.url) details.host = new URL(request.url).hostname;
  if (request.hostname) details.hostname = request.hostname;
  if (request.tabId) details.tabId = request.tabId;
  if (request.active) details.active = true;
  if (request.limit) details.limit = request.limit;
  if (request.button) details.button = request.button;
  if (request.controlType) details.controlType = request.controlType;
  if (request.automationId) details.automationId = request.automationId;
  if (request.text !== undefined || request.value !== undefined) details.textLength = (request.text ?? request.value).length;
  for (const key of ["x", "y", "toX", "toY", "delta"]) {
    if (Number.isInteger(request[key])) details[key] = request[key];
  }
  return details;
}

function auditWindowDetails(observation, prefix) {
  const context = windowContext(observation);
  return {
    [`${prefix}Process`]: context.process,
    [`${prefix}Surface`]: context.surface,
    [`${prefix}TitleHash`]: context.titleHash,
    [`${prefix}FocusedControlHash`]: context.focusedControlHash,
  };
}

function sessionWindowDetails(observation) {
  const context = windowContext(observation);
  return {
    process: context.process,
    surface: context.surface,
    titleHash: context.titleHash,
    focusedControlHash: context.focusedControlHash,
  };
}

function windowContext(observation) {
  const activeWindow = observation?.uia?.activeWindow || {};
  const focused = observation?.uia?.controls?.find((control) => control?.focused);
  return {
    process: typeof activeWindow.process === "string" ? activeWindow.process.slice(0, 80) : null,
    surface: surfaceLabel(activeWindow, focused),
    titleHash: traceHash(activeWindow.title || activeWindow.name),
    focusedControlHash: traceHash(focused?.name || focused?.automationId),
  };
}

function surfaceLabel(activeWindow, focusedControl) {
  const labels = [activeWindow.title, activeWindow.name, focusedControl?.name];
  if (labels.some((label) => isNovaSurfaceLabel(label))) return "nova-local-ui";
  if (/(?:chrome|brave|msedge|firefox|opera|vivaldi)/iu.test(String(activeWindow.process || ""))) return "browser";
  return activeWindow.process ? "desktop-app" : "unknown";
}

function traceHash(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  return createHash("sha256").update(value.trim(), "utf8").digest("hex").slice(0, 12);
}

function isProtectedNovaClose(request, observation, goal) {
  if (!isCloseRequest(request, observation) || goalExplicitlyClosesNova(goal)) return false;
  const activeWindow = observation?.uia?.activeWindow || {};
  const labels = [activeWindow.title, activeWindow.name];
  for (const control of observation?.uia?.controls || []) {
    if (control?.focused && control.controlType === "TabItem") labels.push(control.name);
  }
  return labels.some((label) => isNovaSurfaceLabel(label));
}

function isCloseRequest(request, observation) {
  if (!request) return false;
  if (request.tool === "windows" && request.action === "close") return true;
  if (request.tool === "keyboard" && request.action === "hotkey" && Array.isArray(request.keys)) {
    const chord = request.keys.map((key) => String(key).toUpperCase()).join("+");
    return chord === "CTRL+W" || chord === "ALT+F4";
  }
  if (request.tool === "uia" && request.action === "invoke") {
    return /^(?:close|close tab|tutup)$/iu.test(String(request.name || ""));
  }
  if (request.tool === "mouse" && ["click", "double_click"].includes(request.action)) {
    const point = {
      x: request.x ?? observation?.cursor?.x,
      y: request.y ?? observation?.cursor?.y,
    };
    return (observation?.uia?.controls || []).some((control) =>
      /^(?:close|close tab|tutup)$/iu.test(String(control?.name || ""))
      && pointInside(point, control.bounds));
  }
  return false;
}

function pointInside(point, bounds) {
  if (![point?.x, point?.y, bounds?.left, bounds?.top, bounds?.width, bounds?.height].every(Number.isFinite)) {
    return false;
  }
  return point.x >= bounds.left && point.x <= bounds.left + bounds.width
    && point.y >= bounds.top && point.y <= bounds.top + bounds.height;
}

function isTabCloseShortcut(request) {
  if (request?.tool !== "keyboard" || request.action !== "hotkey" || !Array.isArray(request.keys)) return false;
  return request.keys.map((key) => String(key).toUpperCase()).join("+") === "CTRL+W";
}

function requestedTabCloseLimit(goal) {
  const match = String(goal || "").match(/(?:tutup|tutupin|close)[^\r\n]{0,60}?\b(\d{1,2}|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh)\s+(?:buah\s+)?tab\b/iu);
  if (!match) return null;
  const words = new Map([
    ["satu", 1], ["dua", 2], ["tiga", 3], ["empat", 4], ["lima", 5],
    ["enam", 6], ["tujuh", 7], ["delapan", 8], ["sembilan", 9], ["sepuluh", 10],
  ]);
  const value = /^\d+$/u.test(match[1]) ? Number(match[1]) : words.get(match[1].toLocaleLowerCase("id-ID"));
  return Number.isInteger(value) && value > 0 && value <= 50 ? value : null;
}

function goalExplicitlyClosesNova(goal) {
  return /(?:tutup|tutupin|close)\s+(?:(?:tab|window|jendela|aplikasi)\s+)?(?:nova|localhost(?::4310)?)/iu.test(String(goal || ""));
}

function isNovaSurfaceLabel(label) {
  if (typeof label !== "string") return false;
  const value = label.trim();
  return /localhost(?::4310)?/iu.test(value)
    || /^nova(?:\s*[·|\-–—]\s*|$)/iu.test(value);
}

function safeResult(execution) {
  return {
    ok: execution.ok,
    status: execution.status,
    error: execution.error ? { code: execution.error.code } : null,
  };
}

function roundedTiming(value) {
  return Math.max(0, Math.round(Number(value || 0)));
}
