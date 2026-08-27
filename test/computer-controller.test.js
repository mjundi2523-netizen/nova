import assert from "node:assert/strict";
import test from "node:test";

import { ComputerController } from "../src/computer/computer-controller.js";
import { NovaSession } from "../src/core/session.js";

const config = {
  activeProject: "demo",
  nova: { defaultModel: "gpt-5.6-terra", defaultReasoningEffort: "medium" },
  coder: { defaultModel: "gpt-5.6-sol", defaultReasoningEffort: "medium" },
  computer: { agent: { model: "gpt-5.6-terra", reasoningEffort: "medium" } },
};

function fixture({ steps, routerExecute, uiaInspect, auditLog, maxSteps = 5, maxRepeatedActions = 3 } = {}) {
  const session = new NovaSession(config);
  let capture = 0;
  const removed = [];
  const screen = {
    async execute(action) {
      if (action === "capture_active_window") return { path: `D:/runtime/${++capture}.png`, width: 800, height: 600, left: 0, top: 0, capturedAt: "now" };
      if (action === "get_display_info") return { left: 0, top: 0, width: 800, height: 600, displays: [] };
      return { x: 10, y: 20 };
    },
    async remove(filePath) { removed.push(filePath); },
  };
  const queue = [...(steps || [])];
  const agent = { async nextStep() { return queue.shift() || { status: "done", toolRequest: null, expectedObservation: null, message: "Udah.", metadata: null }; } };
  const executions = [];
  const router = {
    async execute(request, options) {
      executions.push({ request, options });
      return routerExecute ? routerExecute(request, options, executions.length) : { ok: true, status: "completed", request, result: {} };
    },
  };
  let inspection = 0;
  const controller = new ComputerController({
    agent, router, screen,
    uia: { async execute() { return uiaInspect ? uiaInspect(++inspection) : { activeWindow: { name: "Notepad", process: "notepad" }, controls: [] }; } },
    auditLog,
    maxSteps, maxRepeatedActions,
    actionSettleMs: 0,
    createId: () => "task-1",
  });
  return { controller, session, executions, removed };
}

const click = {
  status: "act",
  toolRequest: { tool: "mouse", action: "click", button: "left", permission: "safe" },
  expectedObservation: "Editor is focused",
  message: "",
  metadata: { model: "terra" },
};

test("Computer Controller performs act, observes again, and finishes only after verification", async () => {
  const { controller, session, executions, removed } = fixture({
    steps: [click, { status: "done", toolRequest: null, expectedObservation: null, message: "Udah fokus.", metadata: null }],
  });
  const result = await controller.start({ goal: "Klik editor", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "done");
  assert.equal(executions.length, 1);
  assert.equal(session.lastComputerActions.length, 1);
  assert.ok(removed.length >= 2);
  assert.equal(typeof session.lastComputerResult.performance.totalMs, "number");
  assert.equal(typeof session.lastComputerResult.performance.screenCaptureMs, "number");
  assert.equal(typeof session.lastComputerResult.performance.visionReasoningMs, "number");
});

test("Computer Controller terminates at max steps", async () => {
  const { controller, session, executions } = fixture({ steps: [click, { ...click }], maxSteps: 1 });
  const result = await controller.start({ goal: "Keep clicking", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "blocked");
  assert.match(result.reply, /1 langkah/u);
  assert.equal(executions.length, 1);
});

test("Computer Controller stops repeated actions", async () => {
  const { controller, session, executions } = fixture({ steps: [click, { ...click }, { ...click }], maxRepeatedActions: 1 });
  const result = await controller.start({ goal: "Find it", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "blocked");
  assert.match(result.reply, /terus berulang/u);
  assert.equal(executions.length, 1);
});

test("Computer Controller cancellation prevents additional actions", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { controller, session, executions } = fixture();
  controller.agent.nextStep = async () => {
    await gate;
    return click;
  };
  const running = controller.start({ goal: "Do several things", session, sessionId: "chat-1" });
  await new Promise((resolve) => setImmediate(resolve));
  const cancellation = await controller.cancel("chat-1");
  release();
  const result = await running;
  assert.equal(cancellation.cancelled, true);
  assert.equal(result.computerResult.status, "cancelled");
  assert.equal(executions.length, 0);
});

test("Computer Controller pauses at destructive permission and resumes only after strong confirmation", async () => {
  const destructive = {
    status: "act",
    toolRequest: { tool: "system", action: "shutdown", permission: "destructive" },
    expectedObservation: "Windows starts shutting down",
    message: "",
    metadata: null,
  };
  const { controller, session, executions } = fixture({
    steps: [destructive, { status: "done", toolRequest: null, expectedObservation: null, message: "Confirmed path tested.", metadata: null }],
    routerExecute(request, options) {
      if (!options.confirmed) return { status: "confirmation-required", request, confirmationPhrase: "konfirmasi matikan pc" };
      return { ok: true, status: "completed", request, result: {} };
    },
  });
  const paused = await controller.start({ goal: "Matikan PC", session, sessionId: "chat-1" });
  assert.equal(paused.computerResult.status, "confirmation-required");
  assert.equal(executions.length, 1);
  const generic = await controller.handlePendingInput("iya", session, "chat-1");
  assert.equal(generic.computerResult.status, "confirmation-required");
  assert.equal(executions.length, 1);
  const resumed = await controller.handlePendingInput("konfirmasi matikan pc", session, "chat-1");
  assert.equal(resumed.computerResult.status, "done");
  assert.equal(executions.length, 2);
  assert.equal(executions[1].options.confirmed, true);
});

test("Computer Controller records safe decision and verification context", async () => {
  const events = [];
  const auditLog = { async writeComputer(event, details) { events.push({ event, details }); } };
  const { controller, session } = fixture({
    steps: [click, { status: "done", toolRequest: null, expectedObservation: null, message: "Done", metadata: null }],
    auditLog,
  });
  await controller.start({ goal: "Klik editor", session, sessionId: "chat-1" });
  const decision = events.find((entry) => entry.event === "decision" && entry.details.outcome === "act");
  const verification = events.find((entry) => entry.event === "verification");
  assert.equal(decision.details.action, "mouse.click");
  assert.equal(decision.details.beforeProcess, "notepad");
  assert.equal(decision.details.beforeSurface, "desktop-app");
  assert.match(decision.details.expectedHash, /^[a-f0-9]{12}$/u);
  assert.equal(verification.details.action, "mouse.click");
  assert.equal(verification.details.afterProcess, "notepad");
  assert.equal(session.lastComputerActions[0].beforeWindow.process, "notepad");
});

test("Computer Controller enforces the requested tab-close count and protects the Nova localhost tab", async () => {
  const close = {
    status: "act",
    toolRequest: { tool: "keyboard", action: "hotkey", keys: ["CTRL", "W"], permission: "safe" },
    expectedObservation: "One YouTube tab closes",
    message: "",
    metadata: null,
  };
  const nextTab = {
    status: "act",
    toolRequest: { tool: "keyboard", action: "hotkey", keys: ["CTRL", "TAB"], permission: "safe" },
    expectedObservation: "The next tab is active",
    message: "",
    metadata: null,
  };
  const observations = ["YouTube", "YouTube", "YouTube", "YouTube", "Nova · Local coding companion - Google Chrome"];
  const events = [];
  const { controller, session, executions } = fixture({
    steps: [close, nextTab, close, close, close],
    maxSteps: 10,
    auditLog: { async writeComputer(event, details) { events.push({ event, details }); } },
    uiaInspect(index) {
      const name = observations[Math.min(index - 1, observations.length - 1)];
      return { activeWindow: { name, title: name, process: "chrome" }, controls: [] };
    },
  });
  const result = await controller.start({ goal: "Tutup 3 tab YouTube", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "blocked");
  assert.match(result.reply, /batas 3 aksi tutup tab/u);
  assert.equal(executions.length, 4);
  assert.equal(executions.filter(({ request }) => request.keys?.join("+") === "CTRL+W").length, 3);
  assert.ok(events.some((entry) => entry.event === "guard-blocked"));
  const guard = events.find((entry) => entry.event === "guard-blocked");
  assert.equal(guard.details.guard, "requested-tab-close-limit");
  assert.equal(guard.details.closeLimit, 3);
  assert.equal(guard.details.closeActions, 3);
});

test("Computer Controller protects Nova when a tab-close goal has no numeric limit", async () => {
  const close = {
    status: "act",
    toolRequest: { tool: "keyboard", action: "hotkey", keys: ["CTRL", "W"], permission: "safe" },
    expectedObservation: "A YouTube tab closes",
    message: "",
    metadata: null,
  };
  const events = [];
  const { controller, session, executions } = fixture({
    steps: [close],
    auditLog: { async writeComputer(event, details) { events.push({ event, details }); } },
    uiaInspect() {
      return {
        activeWindow: { name: "Nova · Local coding companion - Google Chrome", process: "chrome" },
        controls: [],
      };
    },
  });
  const result = await controller.start({ goal: "Tutup tab YouTube yang tersisa", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "blocked");
  assert.equal(executions.length, 0);
  const guard = events.find((entry) => entry.event === "guard-blocked");
  assert.equal(guard.details.guard, "protect-nova-control-tab");
  assert.equal(guard.details.beforeSurface, "nova-local-ui");
});

test("Computer Controller blocks a pointer click on Nova's visible close control", async () => {
  const events = [];
  const { controller, session, executions } = fixture({
    steps: [{
      status: "act",
      toolRequest: { tool: "mouse", action: "click", button: "left", permission: "safe" },
      expectedObservation: "The tab closes",
      message: "",
      metadata: null,
    }],
    auditLog: { async writeComputer(event, details) { events.push({ event, details }); } },
    uiaInspect() {
      return {
        activeWindow: { name: "Nova · Local coding companion - Google Chrome", process: "chrome" },
        controls: [{ name: "Close", controlType: "Button", bounds: { left: 0, top: 0, width: 30, height: 40 } }],
      };
    },
  });
  const result = await controller.start({ goal: "Tutup popup itu", session, sessionId: "chat-1" });
  assert.equal(result.computerResult.status, "blocked");
  assert.equal(executions.length, 0);
  assert.equal(events.find((entry) => entry.event === "guard-blocked").details.guard, "protect-nova-control-tab");
});
