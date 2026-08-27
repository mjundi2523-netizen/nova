import {
  DEFAULT_SPEECH_SETTINGS,
  chooseVoice,
  formatSpeechText,
  rankVoices,
  splitSpeechSegments,
} from "./speech.js";
import { BrowserAudioPlayer, TTSClient } from "./tts-client.js";
import { startBrowserBridgeClient } from "./browser-bridge-client.js";

const elements = {
  body: document.body,
  activeProject: document.querySelector("#activeProject"),
  statusPill: document.querySelector("#statusPill"),
  statusText: document.querySelector("#statusText"),
  hudStatus: document.querySelector("#hudStatus"),
  desktopPanel: document.querySelector("#desktopPanel"),
  desktopStatus: document.querySelector("#desktopStatus"),
  desktopAction: document.querySelector("#desktopAction"),
  computerPanel: document.querySelector("#computerPanel"),
  computerStatus: document.querySelector("#computerStatus"),
  computerAction: document.querySelector("#computerAction"),
  computerStep: document.querySelector("#computerStep"),
  computerCancelButton: document.querySelector("#computerCancelButton"),
  activityStrip: document.querySelector("#activityStrip"),
  activityText: document.querySelector("#activityText"),
  voiceNote: document.querySelector("#voiceNote"),
  voiceProvider: document.querySelector("#voiceProvider"),
  cartesiaVoice: document.querySelector("#cartesiaVoice"),
  cartesiaVoiceMeta: document.querySelector("#cartesiaVoiceMeta"),
  elevenlabsVoice: document.querySelector("#elevenlabsVoice"),
  elevenlabsVoiceMeta: document.querySelector("#elevenlabsVoiceMeta"),
  currentVoiceProvider: document.querySelector("#currentVoiceProvider"),
  currentVoiceStatus: document.querySelector("#currentVoiceStatus"),
  chatSessionSelect: document.querySelector("#chatSessionSelect"),
  newSessionButton: document.querySelector("#newSessionButton"),
  deleteSessionButton: document.querySelector("#deleteSessionButton"),
  interactionMode: document.querySelector("#interactionMode"),
  resolvedInteractionMode: document.querySelector("#resolvedInteractionMode"),
  novaModel: document.querySelector("#novaModel"),
  novaEffort: document.querySelector("#novaEffort"),
  novaMode: document.querySelector("#novaMode"),
  coderModel: document.querySelector("#coderModel"),
  coderEffort: document.querySelector("#coderEffort"),
  coderMode: document.querySelector("#coderMode"),
  computerModel: document.querySelector("#computerModel"),
  computerEffort: document.querySelector("#computerEffort"),
  computerMode: document.querySelector("#computerMode"),
  overrideToggle: document.querySelector("#overrideToggle"),
  overrideFields: document.querySelector("#overrideFields"),
  overrideModel: document.querySelector("#overrideModel"),
  overrideEffort: document.querySelector("#overrideEffort"),
  transcript: document.querySelector("#transcript"),
  composer: document.querySelector("#composer"),
  messageInput: document.querySelector("#messageInput"),
  sendButton: document.querySelector("#sendButton"),
  talkButton: document.querySelector("#talkButton"),
  talkLabel: document.querySelector("#talkLabel"),
  speakToggle: document.querySelector("#speakToggle"),
  voiceSelect: document.querySelector("#voiceSelect"),
  testVoiceButton: document.querySelector("#testVoiceButton"),
  replayButton: document.querySelector("#replayButton"),
  resetButton: document.querySelector("#resetButton"),
  conversationLayer: document.querySelector("#conversationLayer"),
  orbStage: document.querySelector("#orbStage"),
  orbCanvas: document.querySelector("#novaOrb"),
  runtimeHud: document.querySelector("#runtimeHud"),
  hudHandle: document.querySelector("#hudHandle"),
  hudCloseButton: document.querySelector("#hudCloseButton"),
};

let models = [];
let session = null;
let chatSessions = [];
let activeChatSessionId = null;
let busy = false;
let recognition = null;
let lastNovaReply = "";
let lastNovaSpeech = "";
let statePoll = null;
let hudHideTimer = null;
let conversationFadeTimer = null;
let hudTouchPinned = false;
let availableVoices = [];
let speechRunId = 0;
let speechPauseTimer = null;
let browserSpeechCompletion = null;
let activeTtsProvider = {
  provider: "browser",
  providerLabel: "Browser",
  status: "Local fallback",
};

const orbController = createNovaOrb(elements.orbCanvas);
const SPEECH_TEST_PHRASES = [
  "Nova?",
  "Hmm?",
  "Oke, gue cek dulu.",
  "Ketemu. Masalahnya ada di auth service.",
  "Coder-nya udah selesai. Dua file berubah dan test-nya lolos.",
  "Yang ini mau langsung gue fix, atau kita bahas dulu?",
];
const ttsClient = new TTSClient({
  audioPlayer: new BrowserAudioPlayer(),
  browserSpeak: speakInBrowser,
  browserStop: stopBrowserSpeaking,
  onStatus: renderTtsPlaybackStatus,
});
startBrowserBridgeClient();

await initialize();

async function initialize() {
  setupHud();
  setupConversationPresence();
  bindEvents();
  setupVoice();
  void loadTtsStatus();
  try {
    const bootstrap = await api("/api/bootstrap");
    models = bootstrap.models;
    session = bootstrap.session;
    chatSessions = bootstrap.chatSessions || [];
    activeChatSessionId = bootstrap.activeSessionId || session.chatSession?.id || null;
    populateAllModelControls();
    renderSession(session, { forceTranscriptScroll: true });
  } catch (error) {
    renderError(error.message);
    updateStatus("ERROR", "Connection failed");
  }
}

function bindEvents() {
  const unlockCloudAudio = () => { void ttsClient.unlockAudio(); };
  window.addEventListener("pointerdown", unlockCloudAudio, { once: true, capture: true });
  window.addEventListener("keydown", unlockCloudAudio, { once: true, capture: true });
  elements.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    submitMessage(elements.messageInput.value);
  });
  elements.messageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      elements.composer.requestSubmit();
    }
  });
  elements.overrideToggle.addEventListener("change", () => {
    elements.overrideFields.hidden = !elements.overrideToggle.checked;
    if (elements.overrideToggle.checked) {
      elements.overrideModel.value = session.settings.coder.model;
      populateEfforts(
        elements.overrideEffort,
        elements.overrideModel.value,
        session.settings.coder.reasoningEffort,
      );
    }
  });
  elements.overrideModel.addEventListener("change", () => {
    populateEfforts(elements.overrideEffort, elements.overrideModel.value);
  });
  for (const agent of ["nova", "coder", "computer"]) {
    elements[`${agent}Model`].addEventListener("change", () =>
      changeAgentSettings(agent, "model"),
    );
    elements[`${agent}Effort`].addEventListener("change", () =>
      changeAgentSettings(agent, "effort"),
    );
  }
  elements.resetButton.addEventListener("click", resetSession);
  elements.replayButton.addEventListener("click", () => speak(lastNovaSpeech || lastNovaReply));
  elements.voiceSelect.addEventListener("change", () => {
    window.localStorage.setItem("nova.voiceURI", elements.voiceSelect.value);
    updateVoiceNote();
  });
  elements.voiceProvider.addEventListener("change", () => {
    window.localStorage.setItem("nova.ttsProvider", elements.voiceProvider.value);
  });
  elements.interactionMode.addEventListener("change", changeInteractionMode);
  elements.chatSessionSelect.addEventListener("change", () => {
    void selectChatSession(elements.chatSessionSelect.value);
  });
  elements.newSessionButton.addEventListener("click", createChatSession);
  elements.deleteSessionButton.addEventListener("click", deleteChatSession);
  elements.computerCancelButton.addEventListener("click", cancelComputerTask);
  elements.testVoiceButton.addEventListener("click", () => {
    speak(SPEECH_TEST_PHRASES.join("\n"));
  });
  elements.speakToggle.addEventListener("change", () => {
    if (!elements.speakToggle.checked) stopSpeaking();
  });
}

function setupHud() {
  const supportsHover = window.matchMedia("(hover: hover)").matches;
  elements.runtimeHud.inert = true;

  const openHud = ({ touchPinned = false } = {}) => {
    window.clearTimeout(hudHideTimer);
    hudTouchPinned = touchPinned;
    elements.body.classList.add("hud-open");
    elements.body.classList.remove("hud-near");
    elements.runtimeHud.inert = false;
    elements.runtimeHud.setAttribute("aria-hidden", "false");
    elements.hudHandle.setAttribute("aria-expanded", "true");
    elements.hudHandle.setAttribute("aria-label", "Hide runtime controls");
  };

  const closeHud = ({ force = false } = {}) => {
    if (!force && (hudTouchPinned || elements.runtimeHud.contains(document.activeElement))) return;
    window.clearTimeout(hudHideTimer);
    hudTouchPinned = false;
    elements.body.classList.remove("hud-open", "hud-near");
    elements.runtimeHud.setAttribute("aria-hidden", "true");
    elements.runtimeHud.inert = true;
    elements.hudHandle.setAttribute("aria-expanded", "false");
    elements.hudHandle.setAttribute("aria-label", "Show runtime controls");
  };

  const scheduleHide = () => {
    window.clearTimeout(hudHideTimer);
    if (hudTouchPinned || elements.runtimeHud.matches(":hover") || elements.runtimeHud.contains(document.activeElement)) return;
    hudHideTimer = window.setTimeout(() => closeHud(), 680);
  };

  if (supportsHover) {
    window.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch") return;
      if (
        elements.conversationLayer.contains(event.target) ||
        elements.conversationLayer.contains(document.activeElement)
      ) {
        elements.body.classList.remove("hud-near");
        return;
      }
      const distanceFromBottom = window.innerHeight - event.clientY;
      const isOpen = elements.body.classList.contains("hud-open");
      if (!isOpen) elements.body.classList.toggle("hud-near", distanceFromBottom <= 190);
      if (distanceFromBottom <= 112) openHud();
      else if (isOpen && !elements.runtimeHud.matches(":hover")) scheduleHide();
    }, { passive: true });
  }

  elements.runtimeHud.addEventListener("pointerenter", () => window.clearTimeout(hudHideTimer));
  elements.runtimeHud.addEventListener("pointerleave", scheduleHide);
  elements.runtimeHud.addEventListener("focusin", () => window.clearTimeout(hudHideTimer));
  elements.runtimeHud.addEventListener("focusout", (event) => {
    if (!elements.runtimeHud.contains(event.relatedTarget)) scheduleHide();
  });
  elements.runtimeHud.addEventListener("change", () => openHud({ touchPinned: hudTouchPinned }));
  elements.hudHandle.addEventListener("click", () => {
    if (elements.body.classList.contains("hud-open")) closeHud({ force: true });
    else openHud({ touchPinned: !supportsHover });
  });
  elements.hudCloseButton.addEventListener("click", () => closeHud({ force: true }));
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && elements.body.classList.contains("hud-open")) {
      closeHud({ force: true });
      elements.hudHandle.focus();
    }
  });
}

function setupConversationPresence() {
  elements.conversationLayer.addEventListener("pointerenter", () => {
    window.clearTimeout(conversationFadeTimer);
    if (elements.conversationLayer.classList.contains("has-conversation")) {
      elements.conversationLayer.classList.add("is-active");
    }
  });
  elements.conversationLayer.addEventListener("pointerleave", () => activateConversation(5000));
  elements.conversationLayer.addEventListener("focusin", () => {
    window.clearTimeout(conversationFadeTimer);
    if (elements.conversationLayer.classList.contains("has-conversation")) {
      elements.conversationLayer.classList.add("is-active");
    }
  });
  elements.conversationLayer.addEventListener("focusout", () => activateConversation(6500));
  elements.transcript.addEventListener("scroll", () => activateConversation(5000), { passive: true });
  elements.transcript.addEventListener("keydown", handleTranscriptKeydown);
}

function activateConversation(delay = 12000) {
  window.clearTimeout(conversationFadeTimer);
  elements.conversationLayer.classList.add("is-active");
  conversationFadeTimer = window.setTimeout(() => {
    if (!elements.conversationLayer.matches(":hover") && !elements.conversationLayer.contains(document.activeElement)) {
      elements.conversationLayer.classList.remove("is-active");
    }
  }, delay);
}

async function submitMessage(rawText) {
  const text = rawText.trim();
  if (!text) return;
  if (busy) {
    if (/^(?:nova[,.]?\s*)?(?:stop|berhenti|batal|batalkan|cancel(?:\s+task)?)\s*[.!]?$/iu.test(text)) {
      await cancelComputerTask();
    }
    return;
  }
  busy = true;
  elements.messageInput.value = "";
  setControlsDisabled(true);
  appendOptimisticUserMessage(text);
  appendTypingIndicator();
  if (looksLikeDirectBrowserAction(text)) {
    updateStatus("DESKTOP_WORKING", "Executing browser action");
  } else {
    updateStatus("THINKING", "Nova is thinking");
  }
  beginStatePolling();

  const coderOverride = elements.overrideToggle.checked
    ? {
        model: elements.overrideModel.value,
        reasoningEffort: elements.overrideEffort.value,
      }
    : null;

  try {
    const result = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ text, coderOverride }),
    });
    session = result.session;
    chatSessions = result.chatSessions || chatSessions;
    activeChatSessionId = result.activeSessionId || session.chatSession?.id || activeChatSessionId;
    lastNovaReply = result.reply;
    lastNovaSpeech = result.spokenText || result.reply;
    removeTypingIndicator();
    renderSession(session);
    if (elements.overrideToggle.checked && result.codingResult) {
      elements.overrideToggle.checked = false;
      elements.overrideFields.hidden = true;
    }
    if (result.shouldSpeak !== false) speak(lastNovaSpeech);
  } catch (error) {
    removeTypingIndicator();
    renderError(error.message);
    updateStatus("ERROR", "Something went wrong");
  } finally {
    removeTypingIndicator();
    endStatePolling();
    busy = false;
    setControlsDisabled(false);
    elements.messageInput.focus();
  }
}

async function changeAgentSettings(agent, changedField) {
  if (busy) return;
  const modelControl = elements[`${agent}Model`];
  const effortControl = elements[`${agent}Effort`];
  if (changedField === "model") {
    populateEfforts(effortControl, modelControl.value, effortControl.value);
  }
  try {
    session = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        agent,
        model: modelControl.value,
        reasoningEffort: effortControl.value,
      }),
    });
    renderSettings(session);
  } catch (error) {
    renderError(error.message);
    renderSettings(session);
  }
}

async function changeInteractionMode() {
  if (busy) return;
  try {
    session = await api("/api/interaction-mode", {
      method: "PUT",
      body: JSON.stringify({ mode: elements.interactionMode.value }),
    });
    renderSettings(session);
  } catch (error) {
    renderError(error.message);
    renderSettings(session);
  }
}

async function createChatSession() {
  await changeChatSession("/api/sessions", {
    method: "POST",
    body: "{}",
  });
}

async function selectChatSession(id) {
  if (!id || id === activeChatSessionId) return;
  await changeChatSession("/api/sessions/active", {
    method: "PUT",
    body: JSON.stringify({ id }),
  });
}

async function deleteChatSession() {
  if (busy || !activeChatSessionId) return;
  const current = chatSessions.find((item) => item.id === activeChatSessionId);
  const title = current?.title || "chat ini";
  if (!window.confirm(`Hapus session “${title}”? Riwayat chat ini nggak bisa dikembalikan.`)) {
    return;
  }
  await changeChatSession(`/api/sessions/${encodeURIComponent(activeChatSessionId)}`, {
    method: "DELETE",
  });
}

async function changeChatSession(url, options) {
  if (busy) return;
  busy = true;
  stopSpeaking();
  setControlsDisabled(true);
  try {
    const context = await api(url, options);
    applyChatSessionContext(context);
  } catch (error) {
    renderError(error.message);
    renderChatSessionControls();
  } finally {
    busy = false;
    setControlsDisabled(false);
    elements.messageInput.focus();
  }
}

function applyChatSessionContext(context) {
  session = context.session;
  chatSessions = context.chatSessions || [];
  activeChatSessionId = context.activeSessionId || session.chatSession?.id || null;
  lastNovaReply = "";
  lastNovaSpeech = "";
  renderSession(session, { forceTranscriptScroll: true });
}

async function resetSession() {
  if (busy) return;
  stopSpeaking();
  const result = await api("/api/session/reset", {
    method: "POST",
    body: "{}",
  });
  if (result.session) {
    session = result.session;
    chatSessions = result.chatSessions || chatSessions;
    activeChatSessionId = result.activeSessionId || session.chatSession?.id || activeChatSessionId;
  } else {
    session = result;
  }
  lastNovaReply = "";
  lastNovaSpeech = "";
  renderSession(session, { forceTranscriptScroll: true });
}

function populateAllModelControls() {
  for (const control of [
    elements.novaModel,
    elements.coderModel,
    elements.computerModel,
    elements.overrideModel,
  ]) {
    control.replaceChildren(
      ...models.map((model) => new Option(model.name, model.id)),
    );
  }
}

function populateEfforts(control, modelId, preferred) {
  const model = models.find((item) => item.id === modelId);
  if (!model) return;
  control.replaceChildren(
    ...model.reasoningEfforts.map(
      (effort) => new Option(capitalize(effort), effort),
    ),
  );
  control.value = model.reasoningEfforts.includes(preferred)
    ? preferred
    : model.defaultReasoningEffort;
}

function renderSession(nextSession, { forceTranscriptScroll = false } = {}) {
  session = nextSession;
  elements.activeProject.textContent = session.activeProject;
  renderChatSessionControls();
  renderSettings(session);
  renderDesktopStatus(session.desktop);
  renderComputerStatus(session.computer);
  renderTranscript(session.conversation, { forceScroll: forceTranscriptScroll });
  updateStatus(session.state, session.statusMessage);
}

function renderChatSessionControls() {
  const sessions = chatSessions.length > 0
    ? chatSessions
    : session?.chatSession
      ? [{ ...session.chatSession, messageCount: session.conversation.length }]
      : [];
  elements.chatSessionSelect.replaceChildren(
    ...sessions.map((item) => {
      const option = new Option(item.title, item.id);
      option.title = `${item.title} · ${item.messageCount ?? 0} messages`;
      return option;
    }),
  );
  if (activeChatSessionId) {
    elements.chatSessionSelect.value = activeChatSessionId;
  }
  elements.deleteSessionButton.disabled = busy || sessions.length === 0;
}

function renderSettings(nextSession) {
  renderInteractionMode(nextSession);
  for (const agent of ["nova", "coder", "computer"]) {
    const settings = nextSession.settings[agent];
    const modelControl = elements[`${agent}Model`];
    const effortControl = elements[`${agent}Effort`];
    modelControl.value = settings.model;
    populateEfforts(effortControl, settings.model, settings.reasoningEffort);
    elements[`${agent}Mode`].textContent = settings.mode;
  }
  if (nextSession.pendingCoderOverride) {
    elements.coderMode.textContent = "Next task override";
  }
}

function renderComputerStatus(computer = {}) {
  const state = computer.state || "unavailable";
  const active = ["seeing", "acting", "verifying", "waiting-for-user", "waiting-for-confirmation", "cancelling"].includes(state);
  elements.computerPanel.dataset.state = state;
  elements.computerStatus.textContent = computerStateLabel(state);
  elements.computerAction.textContent = computer.action || computer.lastAction ||
    (state === "unavailable" ? "Disabled" : "No active task");
  elements.computerStep.textContent = `Step ${computer.step || 0} / ${computer.maxSteps || 0}`;
  elements.computerCancelButton.hidden = !active;
  elements.computerCancelButton.disabled = state === "cancelling";
}

function computerStateLabel(state) {
  return {
    ready: "Ready",
    seeing: "Seeing",
    acting: "Acting",
    verifying: "Verifying",
    "waiting-for-user": "Waiting",
    "waiting-for-confirmation": "Confirm",
    cancelling: "Stopping",
    done: "Done",
    cancelled: "Cancelled",
    blocked: "Blocked",
    unavailable: "Unavailable",
  }[state] || capitalize(state);
}

async function cancelComputerTask() {
  try {
    const result = await api("/api/computer/cancel", { method: "POST", body: "{}" });
    if (result.session) {
      session = result.session;
      renderComputerStatus(session.computer);
      updateStatus(session.state, session.statusMessage);
    }
  } catch (error) {
    renderError(error.message);
  }
}

function renderInteractionMode(nextSession) {
  const interaction = nextSession.interaction || {
    mode: "auto",
    resolvedMode: "conversation",
  };
  elements.interactionMode.value = interaction.mode;
  elements.resolvedInteractionMode.textContent = capitalize(interaction.resolvedMode);
}

function renderDesktopStatus(desktop = {}) {
  const state = desktop.state || "unavailable";
  elements.desktopPanel.dataset.state = state;
  elements.desktopStatus.textContent = capitalize(state);
  const browserConnection = desktop.browser?.connected
    ? `Browser direct · ${capitalize(desktop.browser.browserFamily || "connected")}`
    : "Browser direct · extension offline";
  elements.desktopAction.textContent = desktop.action || desktop.lastAction ||
    (state === "unavailable" ? "Disabled" : browserConnection);
}

function renderTranscript(conversation, { forceScroll = false } = {}) {
  if (!conversation.length) {
    elements.conversationLayer.classList.remove("has-conversation", "is-active");
    elements.transcript.innerHTML = `
      <article class="message nova-message intro-message">
        <div class="message-label">Nova</div>
        <div class="message-body"><p>Siap. Mau ngobrol dulu, atau suruh Coder cek project?</p></div>
      </article>`;
    return;
  }
  const previousScrollTop = elements.transcript.scrollTop;
  const shouldScrollToBottom = forceScroll || isTranscriptNearBottom();
  elements.transcript.replaceChildren(
    ...conversation.map((item) => createMessage(item)),
  );
  elements.conversationLayer.classList.add("has-conversation");
  activateConversation();
  const latestNova = [...conversation].reverse().find((item) => item.role === "nova");
  if (latestNova) {
    lastNovaReply = latestNova.text;
    lastNovaSpeech = latestNova.speechText || formatSpeechText(latestNova.text);
  }
  if (shouldScrollToBottom) scrollTranscriptToBottom();
  else elements.transcript.scrollTop = previousScrollTop;
}

function isTranscriptNearBottom(threshold = 40) {
  const remaining = elements.transcript.scrollHeight
    - elements.transcript.scrollTop
    - elements.transcript.clientHeight;
  return remaining <= threshold;
}

function scrollTranscriptToBottom() {
  elements.transcript.scrollTop = elements.transcript.scrollHeight;
}

function handleTranscriptKeydown(event) {
  const pageDistance = Math.max(80, Math.round(elements.transcript.clientHeight * .85));
  const movements = {
    ArrowUp: -48,
    ArrowDown: 48,
    PageUp: -pageDistance,
    PageDown: pageDistance,
  };
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    elements.transcript.scrollTop = event.key === "Home" ? 0 : elements.transcript.scrollHeight;
    return;
  }
  if (!(event.key in movements)) return;
  event.preventDefault();
  elements.transcript.scrollTop += movements[event.key];
}

function createMessage(item) {
  const article = document.createElement("article");
  article.className = `message ${item.role === "user" ? "user-message" : "nova-message"}`;
  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = item.role === "user" ? "You" : "Nova";
  const body = document.createElement("div");
  body.className = "message-body";
  const paragraph = document.createElement("p");
  paragraph.textContent = item.text;
  body.append(paragraph);
  const metadata = formatMetadata(item.metadata);
  if (metadata) {
    const meta = document.createElement("div");
    meta.className = "message-meta";
    meta.textContent = metadata;
    body.append(meta);
  }
  article.append(label, body);
  return article;
}

function formatMetadata(metadata) {
  if (!metadata) return "";
  const parts = [];
  if (metadata.interaction?.resolvedMode) {
    parts.push(capitalize(metadata.interaction.resolvedMode));
  }
  if (metadata.nova) {
    parts.push(`Nova ${metadata.nova.model} / ${metadata.nova.reasoningEffort}`);
  }
  if (metadata.desktopAgent) {
    parts.push(`Desktop ${metadata.desktopAgent.model} / ${metadata.desktopAgent.reasoningEffort}`);
  }
  if (metadata.coder) {
    const mode = metadata.coder.override ? "task override" : "default";
    parts.push(`Coder ${metadata.coder.model} / ${metadata.coder.reasoningEffort} · ${mode}`);
  }
  return parts.join("  ·  ");
}

function appendOptimisticUserMessage(text) {
  const intro = elements.transcript.querySelector(".intro-message");
  intro?.remove();
  elements.transcript.append(
    createMessage({ role: "user", text, metadata: null }),
  );
  elements.conversationLayer.classList.add("has-conversation");
  activateConversation();
  scrollTranscriptToBottom();
}

function appendTypingIndicator() {
  removeTypingIndicator();
  const article = document.createElement("article");
  article.className = "message nova-message typing-message";
  article.dataset.typingIndicator = "true";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "Nova";

  const bubble = document.createElement("div");
  bubble.className = "message-body typing-bubble";
  bubble.setAttribute("role", "status");
  bubble.setAttribute("aria-label", "Nova is typing");

  const dots = document.createElement("span");
  dots.className = "typing-dots";
  dots.setAttribute("aria-hidden", "true");
  dots.append(
    document.createElement("i"),
    document.createElement("i"),
    document.createElement("i"),
  );
  bubble.append(dots);
  article.append(label, bubble);
  elements.transcript.append(article);
  scrollTranscriptToBottom();
}

function removeTypingIndicator() {
  elements.transcript
    .querySelector('[data-typing-indicator="true"]')
    ?.remove();
}

function renderError(message) {
  const article = createMessage({
    role: "nova",
    text: `Gue belum bisa lanjut: ${message}`,
    metadata: null,
  });
  article.querySelector(".message-body").style.borderColor = "rgba(255,142,142,.35)";
  elements.transcript.append(article);
  elements.conversationLayer.classList.add("has-conversation");
  activateConversation(16000);
  scrollTranscriptToBottom();
}

function updateStatus(state, message) {
  elements.body.dataset.state = state;
  elements.statusPill.dataset.state = state;
  elements.statusText.textContent = shortStatus(state);
  elements.activityText.textContent = message || shortStatus(state);
  elements.hudStatus.textContent = message || shortStatus(state);
  const isBusy = ["THINKING", "CODER_WORKING", "DESKTOP_WORKING", "COMPUTER_WORKING", "LISTENING", "SPEAKING"].includes(state);
  elements.activityStrip.classList.toggle("is-busy", isBusy);
  orbController.setState(state);
}

function shortStatus(state) {
  return {
    IDLE: "Ready",
    LISTENING: "Listening",
    THINKING: "Thinking",
    DESKTOP_WORKING: "Desktop",
    COMPUTER_WORKING: "Computer",
    WAITING_FOR_USER: "Your call",
    CODER_WORKING: "Coder working",
    SPEAKING: "Speaking",
    ERROR: "Error",
  }[state] || state;
}

function looksLikeDirectBrowserAction(value) {
  const input = String(value || "")
    .replace(/^\s*(?:hey\s+)?nova\s*[,.:;-]?\s*/iu, "")
    .trim();
  return /^(?:(?:tutup|tutupin|close|pindah|beralih|switch|fokus)[^\r\n]{0,80}\btab\b|(?:berapa|ada\s+berapa)[^\r\n]{0,40}\btab\b|(?:list|daftar|lihat)[^\r\n]{0,30}\btab\b|(?:reload|refresh|muat ulang|back|kembali|forward|maju)(?:\s+tab)?\b)/iu.test(input);
}

function setControlsDisabled(disabled) {
  elements.messageInput.disabled = disabled;
  elements.sendButton.disabled = disabled;
  elements.talkButton.disabled = !recognition;
  elements.resetButton.disabled = disabled;
  for (const control of [
    elements.novaModel,
    elements.novaEffort,
    elements.coderModel,
    elements.coderEffort,
    elements.computerModel,
    elements.computerEffort,
    elements.overrideToggle,
    elements.overrideModel,
    elements.overrideEffort,
    elements.voiceProvider,
    elements.interactionMode,
    elements.chatSessionSelect,
    elements.newSessionButton,
    elements.deleteSessionButton,
  ]) {
    control.disabled = disabled;
  }
}

function beginStatePolling() {
  endStatePolling();
  statePoll = window.setInterval(async () => {
    try {
      const current = await api("/api/state");
      renderInteractionMode(current);
      renderDesktopStatus(current.desktop);
      renderComputerStatus(current.computer);
      updateStatus(current.state, current.statusMessage);
    } catch {
      // The active chat request owns error presentation.
    }
  }, 650);
}

function endStatePolling() {
  if (statePoll) window.clearInterval(statePoll);
  statePoll = null;
}

function setupVoice() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const hasTts = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  if (Recognition) {
    recognition = new Recognition();
    recognition.lang = "id-ID";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("start", () => {
      elements.talkButton.classList.add("is-listening");
      elements.talkLabel.textContent = "Listening";
      updateStatus("LISTENING", "Listening · speak naturally");
    });
    recognition.addEventListener("result", (event) => {
      let transcript = "";
      let isFinal = false;
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        transcript += event.results[index][0].transcript;
        isFinal ||= event.results[index].isFinal;
      }
      elements.messageInput.value = transcript.trim();
      if (isFinal) submitMessage(transcript);
    });
    recognition.addEventListener("error", (event) => {
      elements.voiceNote.textContent = `STT: ${friendlyVoiceError(event.error)}`;
      updateStatus("ERROR", `Microphone: ${friendlyVoiceError(event.error)}`);
    });
    recognition.addEventListener("end", () => {
      elements.talkButton.classList.remove("is-listening");
      elements.talkLabel.textContent = "Talk";
      if (!busy) updateStatus(session?.state || "IDLE", session?.statusMessage || "Ready");
    });
    elements.talkButton.addEventListener("click", () => {
      if (elements.talkButton.classList.contains("is-listening")) recognition.stop();
      else recognition.start();
    });
  } else {
    elements.talkButton.disabled = true;
    elements.talkButton.title = "Speech recognition is unavailable in this browser";
  }
  if (hasTts) {
    loadVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
  } else {
    elements.voiceSelect.disabled = true;
  }
  elements.voiceNote.dataset.stt = Recognition ? "ready" : "unavailable";
  updateVoiceNote();
}

async function speak(text) {
  if (!text || !elements.speakToggle.checked) return;
  const formatted = formatSpeechText(text);
  if (!formatted) return;
  const result = await ttsClient.speak(formatted, {
    preferredProvider: elements.voiceProvider.value || "auto",
  });
  updateStatus(session?.state || "IDLE", session?.statusMessage || "Ready");
  return result;
}

function speakInBrowser(text) {
  if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
    return Promise.reject(new Error("Browser speech is unavailable."));
  }
  const segments = splitSpeechSegments(text);
  if (segments.length === 0) return Promise.resolve();

  stopBrowserSpeaking();
  const runId = speechRunId;
  const preferredVoiceUri = elements.voiceSelect.value || window.localStorage.getItem("nova.voiceURI") || "";
  const voice = chooseVoice(availableVoices, preferredVoiceUri);
  updateVoiceNote();

  return new Promise((resolve, reject) => {
    browserSpeechCompletion = { runId, resolve, reject };
    const finish = (error = null) => {
      if (browserSpeechCompletion?.runId !== runId) return;
      browserSpeechCompletion = null;
      updateStatus(session?.state || "IDLE", session?.statusMessage || "Ready");
      if (error) reject(error);
      else resolve();
    };

    const speakSegment = (index) => {
      if (runId !== speechRunId) return;
    if (index >= segments.length) {
        finish();
        return;
    }

    const utterance = new SpeechSynthesisUtterance(segments[index]);
    utterance.lang = voice?.lang || "id-ID";
    utterance.voice = voice;
    utterance.rate = DEFAULT_SPEECH_SETTINGS.rate;
    utterance.pitch = DEFAULT_SPEECH_SETTINGS.pitch;
    utterance.volume = DEFAULT_SPEECH_SETTINGS.volume;
    utterance.addEventListener("start", () => {
      if (index === 0) updateStatus("SPEAKING", "Nova is speaking");
    });
    utterance.addEventListener("end", () => {
      if (runId !== speechRunId) return;
      speechPauseTimer = window.setTimeout(
        () => speakSegment(index + 1),
        pauseAfter(segments[index]),
      );
    });
    utterance.addEventListener("error", (event) => {
      if (runId === speechRunId) {
          if (!["canceled", "interrupted"].includes(event.error)) {
          elements.voiceNote.textContent = `TTS error · ${friendlyTtsError(event.error)}`;
        }
          finish(new Error(friendlyTtsError(event.error)));
      }
    });
    window.speechSynthesis.speak(utterance);
    };

  // Chrome can drop the first utterance when speak() follows cancel() in the
  // same task. A short lead-in also keeps the first phoneme from being clipped.
    speechPauseTimer = window.setTimeout(
      () => speakSegment(0),
      DEFAULT_SPEECH_SETTINGS.leadInMs,
    );
  });
}

function stopSpeaking() {
  ttsClient.stop();
}

function stopBrowserSpeaking() {
  speechRunId += 1;
  window.clearTimeout(speechPauseTimer);
  speechPauseTimer = null;
  window.speechSynthesis?.cancel();
  if (browserSpeechCompletion) {
    const { resolve } = browserSpeechCompletion;
    browserSpeechCompletion = null;
    resolve();
  }
}

function loadVoices() {
  availableVoices = rankVoices(window.speechSynthesis.getVoices());
  const previous = elements.voiceSelect.value || window.localStorage.getItem("nova.voiceURI") || "";
  elements.voiceSelect.replaceChildren(
    ...availableVoices.map((voice) =>
      new Option(`${voice.name} · ${voice.lang}`, voice.voiceURI),
    ),
  );
  const selected = chooseVoice(availableVoices, previous);
  if (selected) elements.voiceSelect.value = selected.voiceURI;
  updateVoiceNote();
}

function updateVoiceNote() {
  const hasTts = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const selected = availableVoices.find((voice) => voice.voiceURI === elements.voiceSelect.value);
  const browserVoice = !hasTts ? "unavailable" : selected ? selected.name : "loading";
  const ttsStatus = activeTtsProvider.provider === "browser"
    ? `Browser · ${browserVoice}`
    : activeTtsProvider.providerLabel;
  elements.voiceNote.textContent = `STT ${elements.voiceNote.dataset.stt || "unavailable"} · TTS ${ttsStatus}`;
}

async function loadTtsStatus() {
  try {
    const status = await api("/api/tts/status");
    const savedPreference = window.localStorage.getItem("nova.ttsProvider");
    elements.voiceProvider.value = ["auto", "cartesia", "elevenlabs", "browser"]
      .includes(savedPreference)
      ? savedPreference
      : status.defaultPreference || "auto";
    renderProviderConfiguration("cartesia", status.providers.cartesia);
    renderProviderConfiguration("elevenlabs", status.providers.elevenlabs);
    renderTtsPlaybackStatus(status.current, { playback: false });
  } catch {
    renderTtsPlaybackStatus({
      provider: "browser",
      providerLabel: "Browser",
      status: "Local fallback",
      voiceId: null,
    }, { playback: false });
  }
}

function renderProviderConfiguration(providerId, provider) {
  const voiceElement = elements[`${providerId}Voice`];
  const metaElement = elements[`${providerId}VoiceMeta`];
  if (!provider) {
    voiceElement.textContent = "Unavailable";
    metaElement.textContent = "Local fallback stays ready";
    return;
  }
  if (provider.configured) {
    voiceElement.textContent = compactVoiceId(provider.voiceId);
    voiceElement.title = provider.voiceId;
    metaElement.textContent = provider.quotaRemaining === null
      ? "Configured"
      : `Quota ${provider.quotaRemaining}`;
  } else {
    voiceElement.textContent = provider.voiceId
      ? compactVoiceId(provider.voiceId)
      : "Not configured";
    voiceElement.title = provider.voiceId || "";
    metaElement.textContent = "Skipped in Auto";
  }
}

function renderTtsPlaybackStatus(nextStatus, { playback = true } = {}) {
  activeTtsProvider = {
    provider: nextStatus.provider || "browser",
    providerLabel: nextStatus.providerLabel || providerLabel(nextStatus.provider),
    status: nextStatus.status || "Local fallback",
  };
  elements.currentVoiceProvider.textContent = activeTtsProvider.providerLabel;
  elements.currentVoiceStatus.textContent = activeTtsProvider.status;
  updateVoiceNote();
  if (playback && ["Primary", "Fallback", "Manual", "Local fallback"].includes(activeTtsProvider.status)) {
    updateStatus("SPEAKING", `Nova is speaking · ${activeTtsProvider.providerLabel}`);
  }
}

function compactVoiceId(voiceId) {
  if (!voiceId) return "Not configured";
  return voiceId.length <= 15
    ? voiceId
    : `${voiceId.slice(0, 6)}…${voiceId.slice(-5)}`;
}

function providerLabel(provider) {
  return {
    cartesia: "Cartesia",
    elevenlabs: "ElevenLabs",
    browser: "Browser",
  }[provider] || "Browser";
}

function pauseAfter(segment) {
  return segment.endsWith("...")
    ? DEFAULT_SPEECH_SETTINGS.pauseMs + 70
    : DEFAULT_SPEECH_SETTINGS.pauseMs;
}

function friendlyVoiceError(code) {
  return {
    "not-allowed": "permission denied",
    "audio-capture": "no microphone found",
    "no-speech": "no speech detected",
    network: "recognition service unavailable",
  }[code] || code;
}

function friendlyTtsError(code) {
  return {
    "not-allowed": "audio permission denied",
    "audio-busy": "audio output is busy",
    "voice-unavailable": "selected voice unavailable",
    network: "voice service unavailable",
  }[code] || code || "playback failed";
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function createNovaOrb(canvas) {
  const context = canvas.getContext("2d", { alpha: true });
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const compactViewport = window.matchMedia("(max-width: 680px)").matches;
  const pointCount = reducedMotion ? 260 : compactViewport ? 460 : 684;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const tau = Math.PI * 2;
  let randomState = 0x4e4f5641;
  const random = () => {
    randomState += 0x6d2b79f5;
    let value = randomState;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const normalize = ({ x, y, z }) => {
    const length = Math.hypot(x, y, z) || 1;
    return { x: x / length, y: y / length, z: z / length };
  };
  const cross = (a, b) => normalize({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  });
  const hotspots = [
    normalize({ x: .59, y: .57, z: .58 }),
    normalize({ x: -.61, y: .55, z: .56 }),
    normalize({ x: .57, y: -.6, z: .55 }),
    normalize({ x: -.56, y: -.58, z: .61 }),
    normalize({ x: .58, y: .59, z: -.55 }),
    normalize({ x: -.57, y: .61, z: -.56 }),
    normalize({ x: .6, y: -.55, z: -.58 }),
    normalize({ x: -.59, y: -.57, z: -.57 }),
  ];
  const filamentPairs = [
    [0, 7], [1, 6], [2, 5], [3, 4],
    [0, 3], [1, 2], [4, 7], [5, 6],
    [0, 5], [1, 4], [2, 7], [3, 6],
    [0, 6], [1, 7], [2, 4], [3, 5],
  ];
  const clusteredPointCount = reducedMotion ? 110 : compactViewport ? 180 : 264;
  const filamentPathCount = reducedMotion ? 10 : compactViewport ? 12 : 16;
  const filamentSteps = reducedMotion ? 6 : compactViewport ? 8 : 10;
  const filamentPointCount = filamentPathCount * filamentSteps;
  const shellPointCount = pointCount - clusteredPointCount - filamentPointCount;
  const points = [];

  for (let index = 0; index < clusteredPointCount; index += 1) {
    const seed = random();
    const cluster = index % hotspots.length;
    const center = hotspots[cluster];
    const reference = Math.abs(center.y) < .82 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const tangentA = cross(center, reference);
    const tangentB = cross(center, tangentA);
    const angle = random() * tau;
    const spread = .025 + Math.pow(random(), 1.55) * .28;
    let vector = normalize({
      x: center.x + tangentA.x * Math.cos(angle) * spread + tangentB.x * Math.sin(angle) * spread,
      y: center.y + tangentA.y * Math.cos(angle) * spread + tangentB.y * Math.sin(angle) * spread,
      z: center.z + tangentA.z * Math.cos(angle) * spread + tangentB.z * Math.sin(angle) * spread,
    });
    const interior = random() < .22;
    let radius = interior ? .26 + Math.pow(random(), .76) * .62 : .83 + random() * .24;
    const satellite = !interior && random() < .025;
    if (satellite) radius += .05 + random() * .07;
    const core = !satellite && random() < .12;
    points.push({
      x: vector.x * radius,
      y: vector.y * radius,
      z: vector.z * radius,
      cluster,
      kind: "cluster",
      filament: -1,
      filamentStep: -1,
      interior,
      radius,
      satellite,
      core,
      hot: core ? .96 + random() * .24 : .56 + random() * .36,
      violet: cluster === 1 || cluster === 6 || cluster === 4 && index % 4 === 0,
      seed,
      drift: .0025 + random() * .0085,
    });
  }

  for (let filament = 0; filament < filamentPathCount; filament += 1) {
    const [startIndex, endIndex] = filamentPairs[filament];
    const start = hotspots[startIndex];
    const end = hotspots[endIndex];
    const bend = cross(start, end);
    const bendAmount = (random() - .5) * .12;
    for (let step = 0; step < filamentSteps; step += 1) {
      const seed = random();
      const progress = (step + 1) / (filamentSteps + 1);
      const arc = Math.sin(progress * Math.PI) * bendAmount;
      const jitter = .008 + random() * .018;
      const x = start.x * (1 - progress) + end.x * progress + bend.x * arc + (random() - .5) * jitter;
      const y = start.y * (1 - progress) + end.y * progress + bend.y * arc + (random() - .5) * jitter;
      const z = start.z * (1 - progress) + end.z * progress + bend.z * arc + (random() - .5) * jitter;
      const radius = Math.hypot(x, y, z);
      points.push({
        x, y, z,
        cluster: -1,
        kind: "filament",
        filament,
        filamentStep: step,
        interior: true,
        radius,
        satellite: false,
        core: step === Math.floor(filamentSteps / 2) && filament % 3 === 0,
      hot: .34 + random() * .34,
        violet: filament % 5 === 1,
        seed,
      drift: .0018 + random() * .0045,
      });
    }
  }

  for (let index = 0; index < shellPointCount; index += 1) {
    const seed = random();
    const y = 1 - (index / Math.max(1, shellPointCount - 1)) * 2;
    const ringRadius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * index + (random() - .5) * .11;
    const vector = normalize({
      x: Math.cos(theta) * ringRadius + (random() - .5) * .025,
      y: y + (random() - .5) * .025,
      z: Math.sin(theta) * ringRadius + (random() - .5) * .025,
    });
    const interior = random() < .46;
    let radius = interior ? .08 + Math.pow(random(), .84) * .82 : .84 + random() * .24;
    const satellite = !interior && random() < .04;
    if (satellite) radius += .04 + random() * .08;
    points.push({
      x: vector.x * radius,
      y: vector.y * radius,
      z: vector.z * radius,
      cluster: -1,
      kind: interior ? "interior" : "shell",
      filament: -1,
      filamentStep: -1,
      interior,
      radius,
      satellite,
      core: interior && radius < .38 && random() < .24,
      hot: interior ? .34 + random() * .32 : .18 + random() * .32,
      violet: index % 43 === 0,
      seed,
      drift: .002 + random() * .008,
    });
  }

  const centerVisualMass = () => {
    let totalWeight = 0;
    const centroid = points.reduce((center, point) => {
      const weight = .72 + point.hot * .34 + (point.core ? .18 : 0);
      totalWeight += weight;
      center.x += point.x * weight;
      center.y += point.y * weight;
      center.z += point.z * weight;
      return center;
    }, { x: 0, y: 0, z: 0 });
    centroid.x /= totalWeight;
    centroid.y /= totalWeight;
    centroid.z /= totalWeight;
    for (const point of points) {
      point.x -= centroid.x;
      point.y -= centroid.y;
      point.z -= centroid.z;
      const radius = Math.hypot(point.x, point.y, point.z) || 1;
      const boundary = point.satellite ? 1.17 : point.kind === "filament" ? .98 : 1.08;
      if (radius > boundary) {
        const scale = boundary / radius;
        point.x *= scale;
        point.y *= scale;
        point.z *= scale;
      }
      point.radius = Math.hypot(point.x, point.y, point.z);
    }
  };
  centerVisualMass();
  centerVisualMass();

  const connections = [];
  const connectionKeys = new Set();
  const addConnection = (from, to, strength = 1, type = "local") => {
    if (from === to) return;
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    const key = `${low}:${high}`;
    if (connectionKeys.has(key)) return;
    connectionKeys.add(key);
    const sharedCluster = points[low].cluster >= 0 && points[low].cluster === points[high].cluster;
    const sharedFilament = points[low].filament >= 0 && points[low].filament === points[high].filament;
    connections.push({
      from: low,
      to: high,
      strength,
      energy: random(),
      phase: random() * tau,
      type: sharedCluster ? "cluster" : sharedFilament ? "filament" : type,
      cluster: sharedCluster ? points[low].cluster : -1,
      flowStep: sharedFilament ? Math.min(points[low].filamentStep, points[high].filamentStep) : -1,
      hot: sharedCluster && (points[low].core || points[high].core || points[low].hot + points[high].hot > 1.65),
      violet: sharedCluster && (points[low].cluster === 1 || points[low].cluster === 6) || random() < .055,
    });
  };
  for (let index = 0; index < points.length; index += 1) {
    const nearest = points
      .map((point, candidate) => ({
        candidate,
        distance:
          (points[index].x - point.x) ** 2 +
          (points[index].y - point.y) ** 2 +
          (points[index].z - point.z) ** 2,
      }))
      .filter((item) => item.candidate !== index)
      .sort((a, b) => {
        const aAffinity = points[index].cluster >= 0 && points[a.candidate].cluster === points[index].cluster
          ? .62
          : points[index].filament >= 0 && points[a.candidate].filament === points[index].filament
            ? .38
            : 1;
        const bAffinity = points[index].cluster >= 0 && points[b.candidate].cluster === points[index].cluster
          ? .62
          : points[index].filament >= 0 && points[b.candidate].filament === points[index].filament
            ? .38
            : 1;
        return a.distance * aAffinity - b.distance * bAffinity;
      });
    const localCount = (reducedMotion ? 5 : 7)
      + (points[index].cluster >= 0 ? 2 : 0)
      + (points[index].interior ? 2 : 0)
      + (points[index].core ? 1 : 0)
      - (points[index].satellite ? 3 : 0)
      + (index % 17 === 0 ? 1 : 0);
    nearest.slice(0, localCount).forEach((item, rank) => addConnection(index, item.candidate, rank < 4 ? 1 : .68));
  }
  const filamentGroups = Array.from({ length: filamentPathCount }, (_, filament) => points
    .map((point, index) => ({ point, index }))
    .filter((item) => item.point.filament === filament)
    .sort((a, b) => a.point.filamentStep - b.point.filamentStep));
  filamentGroups.forEach((group) => {
    group.forEach((item, step) => {
      if (step > 0) addConnection(group[step - 1].index, item.index, 1.18, "filament");
      if (step > 1) addConnection(group[step - 2].index, item.index, .62, "filament");
    });
  });
  const clusterGroups = hotspots.map((_, cluster) => points
    .map((point, index) => ({ point, index }))
    .filter((item) => item.point.cluster === cluster)
    .sort((a, b) => b.point.hot - a.point.hot));
  for (let cluster = 0; cluster < clusterGroups.length; cluster += 1) {
    const current = clusterGroups[cluster];
    const next = clusterGroups[(cluster + 1) % clusterGroups.length];
    const across = clusterGroups[(cluster + 3) % clusterGroups.length];
    for (let bridge = 0; bridge < (reducedMotion ? 2 : 6); bridge += 1) {
      addConnection(current[bridge].index, next[(bridge * 5 + 3) % next.length].index, .44);
      addConnection(current[bridge + 4].index, across[(bridge * 7 + 2) % across.length].index, .36);
    }
  }
  const interiorNodes = points
    .map((point, index) => ({ point, index }))
    .filter((item) => item.point.interior)
    .sort((a, b) => a.point.radius - b.point.radius);
  interiorNodes.slice(0, reducedMotion ? 28 : 90).forEach((item, index) => {
    const destinationGroup = clusterGroups[(index * 3) % clusterGroups.length];
    const destination = destinationGroup[(index * 7 + 5) % destinationGroup.length];
    addConnection(item.index, destination.index, .42);
  });
  canvas.dataset.nodes = String(points.length);
  canvas.dataset.connections = String(connections.length);
  const balance = points.reduce((center, point) => {
    const weight = .72 + point.hot * .34 + (point.core ? .18 : 0);
    center.weight += weight;
    center.x += point.x * weight;
    center.y += point.y * weight;
    center.z += point.z * weight;
    return center;
  }, { x: 0, y: 0, z: 0, weight: 0 });
  canvas.dataset.balanceError = String(Math.hypot(balance.x, balance.y, balance.z) / balance.weight);
  canvas.dataset.maxRadius = String(Math.max(...points.map((point) => point.radius)));

  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  let state = "THINKING";
  let rotation = 0;
  let tilt = -0.08;
  let lastTime = performance.now();
  let pointerX = 0;
  let pointerY = 0;
  let targetPointerX = 0;
  let targetPointerY = 0;
  let visible = true;

  const resize = () => {
    const bounds = canvas.getBoundingClientRect();
    width = Math.max(1, bounds.width);
    height = Math.max(1, bounds.height);
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  };

  new ResizeObserver(resize).observe(canvas);
  resize();
  window.addEventListener("pointermove", (event) => {
    targetPointerX = (event.clientX / window.innerWidth - 0.5) * 2;
    targetPointerY = (event.clientY / window.innerHeight - 0.5) * 2;
  }, { passive: true });
  document.addEventListener("visibilitychange", () => {
    visible = !document.hidden;
    if (visible) {
      lastTime = performance.now();
      requestAnimationFrame(draw);
    }
  });

  const stateProfile = () => ({
    IDLE: { speed: 0.000034, pulse: 0.2, color: [11, 185, 255] },
    LISTENING: { speed: 0.000046, pulse: 0.42, color: [20, 220, 255] },
    THINKING: { speed: 0.000064, pulse: 0.38, color: [14, 197, 255] },
    WAITING_FOR_USER: { speed: 0.000028, pulse: 0.2, color: [35, 178, 238] },
    CODER_WORKING: { speed: 0.000052, pulse: 0.4, color: [35, 157, 255] },
    SPEAKING: { speed: 0.000042, pulse: 0.46, color: [21, 214, 255] },
    ERROR: { speed: 0.000025, pulse: 0.12, color: [205, 98, 147] },
  }[state] || { speed: 0.000034, pulse: 0.2, color: [11, 185, 255] });

  function draw(timestamp) {
    if (!visible) return;
    const delta = Math.min(34, timestamp - lastTime);
    lastTime = timestamp;
    const profile = stateProfile();
    if (!reducedMotion) rotation += delta * profile.speed;
    pointerX += (targetPointerX - pointerX) * 0.025;
    pointerY += (targetPointerY - pointerY) * 0.025;
    tilt += ((-0.08 + pointerY * 0.055) - tilt) * 0.02;

    context.clearRect(0, 0, width, height);
    const centerX = width / 2 + pointerX * width * 0.008;
    const centerY = height / 2 + pointerY * height * 0.006;
    const orbRadius = Math.min(width, height) * 0.38;
    const glow = context.createRadialGradient(centerX, centerY, orbRadius * .06, centerX, centerY, orbRadius * 1.25);
    glow.addColorStop(0, `rgba(${profile.color.join(",")},${0.105 + profile.pulse * .15})`);
    glow.addColorStop(.46, `rgba(${profile.color.join(",")},${0.044 + profile.pulse * .075})`);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    const cosY = Math.cos(rotation);
    const sinY = Math.sin(rotation);
    const cosX = Math.cos(tilt);
    const sinX = Math.sin(tilt);
    const projected = points.map((point, index) => {
      const breathing = 1 + Math.sin(timestamp * 0.00042 + point.seed * tau) * (0.006 + profile.pulse * .011);
      const drift = reducedMotion ? 0 : Math.sin(timestamp * (0.00016 + point.seed * .00008) + point.seed * 19) * point.drift;
      const x0 = point.x * breathing + drift;
      const y0 = point.y * breathing + Math.cos(timestamp * .00013 + point.seed * 11) * point.drift * .55;
      const z0 = point.z * breathing - drift * .65;
      const x1 = x0 * cosY - z0 * sinY;
      const z1 = x0 * sinY + z0 * cosY;
      const y2 = y0 * cosX - z1 * sinX;
      const z2 = y0 * sinX + z1 * cosX;
      const perspective = 2.72 / (3.35 - z2);
      return {
        index,
        x: centerX + x1 * orbRadius * perspective,
        y: centerY + y2 * orbRadius * perspective,
        z: z2,
        perspective,
        seed: point.seed,
        cluster: point.cluster,
        kind: point.kind,
        filament: point.filament,
        filamentStep: point.filamentStep,
        interior: point.interior,
        satellite: point.satellite,
        core: point.core,
        radius: point.radius,
        hot: point.hot,
        violet: point.violet,
      };
    });

    context.globalCompositeOperation = "lighter";
    for (let cluster = 0; cluster < clusterGroups.length; cluster += 1) {
      const visibleCluster = projected.filter((point) => point.cluster === cluster && point.z > -.52);
      if (!visibleCluster.length) continue;
      const clusterX = visibleCluster.reduce((sum, point) => sum + point.x, 0) / visibleCluster.length;
      const clusterY = visibleCluster.reduce((sum, point) => sum + point.y, 0) / visibleCluster.length;
      const clusterDepth = visibleCluster.reduce((sum, point) => sum + point.z, 0) / visibleCluster.length;
      const clusterPulse = .78 + Math.sin(timestamp * .0012 - cluster * Math.PI / 4) * .22;
      const clusterRadius = orbRadius * (.086 + Math.max(0, clusterDepth + .5) * .025);
      const clusterGlow = context.createRadialGradient(clusterX, clusterY, 0, clusterX, clusterY, clusterRadius);
      const clusterColor = cluster === 1 || cluster === 6 ? "141,99,255" : "0,199,255";
      clusterGlow.addColorStop(0, `rgba(${clusterColor},${.19 * clusterPulse})`);
      clusterGlow.addColorStop(.24, `rgba(${clusterColor},${.085 * clusterPulse})`);
      clusterGlow.addColorStop(.52, `rgba(${clusterColor},${.03 * clusterPulse})`);
      clusterGlow.addColorStop(1, `rgba(${clusterColor},0)`);
      context.fillStyle = clusterGlow;
      context.fillRect(clusterX - clusterRadius, clusterY - clusterRadius, clusterRadius * 2, clusterRadius * 2);
    }

    context.lineCap = "round";
    const lineBuckets = Array.from({ length: 10 }, () => []);
    const hotLinks = [];
    const travelers = [];
    const activeState = ["THINKING", "CODER_WORKING", "LISTENING", "SPEAKING"].includes(state);
    for (let index = 0; index < connections.length; index += 1) {
      const connection = connections[index];
      const from = projected[connection.from];
      const to = projected[connection.to];
      const depth = Math.max(.03, Math.min(1, (((from.z + to.z) * .5) + 1.45) / 2.9));
      let depthBucket = Math.min(4, Math.floor(depth * 5));
      if (connection.strength < .75) depthBucket = Math.max(0, depthBucket - 1);
      if (connection.type === "filament" && !connection.hot) depthBucket = Math.max(0, depthBucket - 1);
      if (connection.hot) depthBucket = Math.min(4, depthBucket + 1);
      const violet = connection.violet;
      lineBuckets[(violet ? 5 : 0) + depthBucket].push({ from, to });
      if (connection.hot) hotLinks.push({ connection, from, to, depth, violet });

      const travelSpeed = activeState ? .00265 : .00142;
      const sequenceOffset = connection.flowStep >= 0 ? -connection.flowStep * .48 : 0;
      const energyThreshold = connection.hot
        ? .24
        : connection.type === "filament"
          ? activeState ? .42 : .62
          : activeState ? .48 : .76;
      const travel = connection.energy > energyThreshold
        ? Math.max(0, Math.sin(timestamp * travelSpeed + connection.phase + sequenceOffset)) ** (activeState ? 7 : 11)
        : 0;
      if (travel > .16) travelers.push({ connection, from, to, depth, violet, travel, travelSpeed });
    }

    const lineAlpha = [.058, .086, .122, .174, .245];
    const lineWidths = [.34, .4, .49, .62, .78];
    for (let bucket = 0; bucket < lineBuckets.length; bucket += 1) {
      const segments = lineBuckets[bucket];
      if (!segments.length) continue;
      const depthBucket = bucket % 5;
      const violet = bucket >= 5;
      context.beginPath();
      for (const segment of segments) {
        context.moveTo(segment.from.x, segment.from.y);
        context.lineTo(segment.to.x, segment.to.y);
      }
      context.strokeStyle = violet
        ? `rgba(130,98,255,${lineAlpha[depthBucket] * .92})`
        : `rgba(${profile.color.join(",")},${lineAlpha[depthBucket]})`;
      context.lineWidth = lineWidths[depthBucket];
      context.stroke();
    }

    for (const link of hotLinks) {
      const cognitivePulse = .62 + Math.sin(timestamp * .00155 - link.connection.cluster * Math.PI / 4 + link.connection.phase) * .38;
      const color = link.violet ? [157, 116, 255] : [20, 215, 255];
      context.beginPath();
      context.moveTo(link.from.x, link.from.y);
      context.lineTo(link.to.x, link.to.y);
      context.strokeStyle = `rgba(${color.join(",")},${.075 + link.depth * .145 + cognitivePulse * .14})`;
      context.lineWidth = .5 + link.depth * .58;
      context.stroke();
    }

    for (const traveler of travelers) {
      const color = traveler.violet ? [164, 126, 255] : [34, 224, 255];
      const progress = (Math.sin(timestamp * traveler.travelSpeed * .44 + traveler.connection.phase) + 1) * .5;
      const pulseX = traveler.from.x + (traveler.to.x - traveler.from.x) * progress;
      const pulseY = traveler.from.y + (traveler.to.y - traveler.from.y) * progress;
      context.beginPath();
      context.moveTo(traveler.from.x, traveler.from.y);
      context.lineTo(traveler.to.x, traveler.to.y);
      context.strokeStyle = `rgba(${color.join(",")},${traveler.travel * (.22 + profile.pulse * .34)})`;
      context.lineWidth = .56 + traveler.depth * .7 + traveler.travel * .55;
      context.stroke();
      context.beginPath();
      context.arc(pulseX, pulseY, .9 + traveler.travel * 2.1, 0, tau);
      context.fillStyle = `rgba(${color.join(",")},${.3 + traveler.travel * .65})`;
      context.fill();
    }

    for (const point of [...projected].sort((a, b) => a.z - b.z)) {
      const depth = Math.max(0.08, (point.z + 1) * .5);
      const stateWave = state === "SPEAKING"
        ? (Math.sin(timestamp * .008 + point.seed * 8) + 1) * .5
        : state === "LISTENING"
          ? (Math.sin(timestamp * .005 + point.seed * 5) + 1) * .5
          : 0;
      const hotspotPulse = point.hot > .72
        ? Math.max(0, Math.sin(timestamp * .00155 - point.cluster * .82 + point.seed * 3.2)) ** 2 * point.hot
        : 0;
      const filamentWave = point.kind === "filament"
        ? Math.max(0, Math.sin(timestamp * .0025 - point.filamentStep * .62 + point.filament * .47)) ** 3
        : 0;
      const coreBoost = point.core ? .92 : 0;
      const radius = (.46 + depth * 1.2 + point.hot * .52 + stateWave * .58 + hotspotPulse * .62 + filamentWave * .42 + coreBoost) * point.perspective;
      const violet = point.violet || state === "CODER_WORKING" && point.cluster === 4;
      const color = violet ? [160, 122, 255] : point.core ? [61, 230, 255] : profile.color;
      context.beginPath();
      context.arc(point.x, point.y, radius * (3.35 + point.hot * 2.2 + coreBoost), 0, tau);
      context.fillStyle = `rgba(${color.join(",")},${.012 + depth * .026 + hotspotPulse * .038 + filamentWave * .02 + coreBoost * .016})`;
      context.fill();
      context.beginPath();
      context.arc(point.x, point.y, radius, 0, tau);
      context.fillStyle = `rgba(${color.join(",")},${Math.min(1, .42 + depth * .58 + point.hot * .14 + hotspotPulse * .2 + filamentWave * .18)})`;
      context.fill();
    }
    context.globalCompositeOperation = "source-over";
    requestAnimationFrame(draw);
  }

  requestAnimationFrame(draw);
  return {
    setState(nextState) {
      state = nextState;
    },
  };
}
