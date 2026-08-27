import { NovaCore } from "./nova.js";
import { NovaSession } from "./session.js";
import { InteractionLayer } from "../interaction/interaction-layer.js";

const MAX_SESSION_TITLE_LENGTH = 48;

export class ChatSessionManager {
  constructor({
    config,
    conversationAgent,
    codingAgent,
    desktopControl = null,
    desktopAgent = null,
    computerController = null,
    createId = () => crypto.randomUUID(),
    now = () => new Date().toISOString(),
  }) {
    this.config = config;
    this.conversationAgent = conversationAgent;
    this.codingAgent = codingAgent;
    this.desktopControl = desktopControl;
    this.desktopAgent = desktopAgent;
    this.computerController = computerController;
    this.createId = createId;
    this.now = now;
    this.records = new Map();
    this.activeSessionId = null;
    this.sequence = 0;
    this.busy = false;
    this.createSessionRecord();
  }

  get activeRecord() {
    const record = this.records.get(this.activeSessionId);
    if (!record) throw new Error("Active chat session is unavailable.");
    return record;
  }

  get session() {
    return this.activeRecord.session;
  }

  async bootstrap(options = {}) {
    const record = this.activeRecord;
    const result = await record.core.bootstrap(options);
    return {
      ...result,
      session: this.decorateSnapshot(result.session, record),
      chatSessions: this.listSessions(),
      activeSessionId: record.id,
    };
  }

  snapshot() {
    return this.decorateSnapshot(this.activeRecord.session.snapshot(), this.activeRecord);
  }

  listSessions() {
    return [...this.records.values()].map((record) => ({
      id: record.id,
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      messageCount: record.session.conversation.length,
      active: record.id === this.activeSessionId,
    }));
  }

  createSession({ title } = {}) {
    this.assertIdle();
    const record = this.createSessionRecord({ title });
    return this.context(record);
  }

  selectSession(id) {
    this.assertIdle();
    const record = this.requireRecord(id);
    this.activeSessionId = record.id;
    return this.context(record);
  }

  deleteSession(id) {
    this.assertIdle();
    const record = this.requireRecord(id);
    this.records.delete(record.id);

    if (this.records.size === 0) {
      this.createSessionRecord();
    } else if (this.activeSessionId === record.id) {
      this.activeSessionId = [...this.records.values()]
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]
        .id;
    }

    return {
      ...this.context(this.activeRecord),
      deletedSessionId: record.id,
    };
  }

  async handleInput(input) {
    this.assertIdle({ allowComputerTask: true });
    this.busy = true;
    const record = this.activeRecord;
    try {
      const result = await record.interactionLayer.handleInput(input);
      if (record.autoTitle) {
        record.title = titleFromInput(input.text, record.title);
        record.autoTitle = false;
      }
      this.touch(record);
      return {
        ...result,
        session: this.decorateSnapshot(result.session, record),
        chatSessions: this.listSessions(),
        activeSessionId: record.id,
      };
    } finally {
      this.busy = false;
    }
  }

  async cancelComputerTask() {
    if (!this.computerController) {
      const error = new Error("Computer Agent is unavailable.");
      error.statusCode = 501;
      throw error;
    }
    const record = this.activeRecord;
    const result = await this.computerController.cancel(record.id);
    return {
      ...result,
      session: this.decorateSnapshot(record.session.snapshot(), record),
      chatSessions: this.listSessions(),
      activeSessionId: record.id,
    };
  }

  async updateSettings(input) {
    this.assertIdle();
    const record = this.activeRecord;
    const snapshot = await record.core.updateSettings(input);
    this.touch(record);
    return this.decorateSnapshot(snapshot, record);
  }

  updateMode(mode) {
    this.assertIdle();
    const record = this.activeRecord;
    const snapshot = record.interactionLayer.updateMode(mode);
    this.touch(record);
    return this.decorateSnapshot(snapshot, record);
  }

  resetActiveSession() {
    this.assertIdle();
    const record = this.activeRecord;
    record.session.resetConversation();
    this.touch(record);
    return this.context(record);
  }

  context(record = this.activeRecord) {
    return {
      session: this.decorateSnapshot(record.session.snapshot(), record),
      chatSessions: this.listSessions(),
      activeSessionId: record.id,
    };
  }

  createSessionRecord({ title } = {}) {
    this.sequence += 1;
    const id = this.createId();
    const timestamp = this.now();
    const session = new NovaSession(this.config);
    const core = new NovaCore({
      config: this.config,
      session,
      conversationAgent: this.conversationAgent,
      codingAgent: this.codingAgent,
    });
    const interactionLayer = new InteractionLayer({
      core,
      session,
      desktopControl: this.desktopControl,
      desktopAgent: this.desktopAgent,
      computerController: this.computerController,
      sessionId: id,
    });
    const normalizedTitle = normalizeTitle(title);
    const record = {
      id,
      title: normalizedTitle || `Chat ${this.sequence}`,
      autoTitle: !normalizedTitle,
      createdAt: timestamp,
      updatedAt: timestamp,
      session,
      core,
      interactionLayer,
    };
    this.records.set(id, record);
    this.activeSessionId = id;
    return record;
  }

  requireRecord(id) {
    if (typeof id !== "string" || !this.records.has(id)) {
      const error = new Error("Chat session was not found.");
      error.statusCode = 404;
      throw error;
    }
    return this.records.get(id);
  }

  decorateSnapshot(snapshot, record) {
    return {
      ...snapshot,
      desktop: this.desktopControl?.snapshot() || {
        state: "unavailable",
        action: null,
        lastAction: null,
        updatedAt: null,
      },
      computer: this.computerController?.snapshot(record.id) || {
        state: "unavailable",
        step: 0,
        maxSteps: 0,
        action: null,
        lastAction: null,
        goal: null,
        taskId: null,
        updatedAt: null,
      },
      chatSession: {
        id: record.id,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      },
    };
  }

  touch(record) {
    record.updatedAt = this.now();
  }

  assertIdle({ allowComputerTask = false } = {}) {
    const computerActive = this.computerController?.isActive(this.activeSessionId) === true;
    if (!this.busy && (allowComputerTask || !computerActive)) return;
    const error = new Error("Nova is already handling another message.");
    error.statusCode = 409;
    throw error;
  }
}

function titleFromInput(value, fallback) {
  const title = normalizeTitle(
    String(value || "")
      .replace(/^nova[,.]?\s*/iu, "")
      .replace(/\s+/gu, " "),
  );
  return title || fallback;
}

function normalizeTitle(value) {
  if (typeof value !== "string") return "";
  const title = value.trim().replace(/\s+/gu, " ");
  if (!title) return "";
  if (title.length <= MAX_SESSION_TITLE_LENGTH) return title;
  return `${title.slice(0, MAX_SESSION_TITLE_LENGTH - 1).trimEnd()}…`;
}
