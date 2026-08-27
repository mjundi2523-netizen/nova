import {
  desktopIntentSchemaPath,
  projectRoot,
} from "../config.js";

const ROUTES = new Set([
  "no-match",
  "invoke-desktop",
  "invoke-computer",
  "request-clarification",
]);

export class DesktopAgent {
  constructor({
    provider,
    activeProject,
    activeProjectPath,
    websites = {},
    model,
    reasoningEffort,
  }) {
    this.provider = provider;
    this.activeProject = activeProject;
    this.activeProjectPath = activeProjectPath;
    this.websites = websites;
    this.model = model;
    this.reasoningEffort = reasoningEffort;
  }

  async interpret({ input, session }, options = {}) {
    const execution = await this.provider.executeStructured({
      projectPath: projectRoot,
      model: this.model,
      reasoningEffort: this.reasoningEffort,
      sandbox: "read-only",
      schemaPath: desktopIntentSchemaPath,
      prompt: buildDesktopIntentPrompt({
        input,
        session,
        activeProject: this.activeProject,
        activeProjectPath: this.activeProjectPath,
        websites: this.websites,
      }),
    }, options);

    validateDesktopIntentResult(execution.result);
    return {
      ...execution.result,
      request: compactDesktopRequest(execution.result.request),
      computerGoal: execution.result.computerGoal ?? null,
      metadata: {
        model: this.model,
        reasoningEffort: this.reasoningEffort,
        threadId: execution.threadId,
        durationMs: execution.durationMs,
      },
    };
  }
}

export function buildDesktopIntentPrompt({
  input,
  session,
  activeProject,
  activeProjectPath,
  websites = {},
}) {
  const recentConversation = session.conversation
    .slice(-8)
    .map((item) => ({ role: item.role, text: item.text }));

  return [
    "You are Nova Desktop Agent, a dedicated semantic router for local Windows actions.",
    "Understand natural Indonesian, English, slang, indirect wording, and relevant conversational context. Do not require a fixed command phrase.",
    "You only classify intent and produce one structured request. You never execute commands, use a shell, inspect files, or answer general conversation.",
    "Return no-match for conversation, questions, coding/repository work, explanations, opinions, and any message that is not a request to operate the local PC.",
    "Return invoke-desktop only when the user clearly asks Nova to perform one supported deterministic local desktop action.",
    "Return invoke-computer when the user asks Nova to look at the screen, find or click a visible target, inspect a visible error, close a popup, or complete a multi-step computer task that requires perception and verification.",
    "Examples for invoke-computer: 'tutup popup itu'; 'klik tombol biru di kanan atas'; 'lihat layar gue'; 'buka YouTube terus cari tutorial VLAN'; 'buka Settings lalu aktifkan Bluetooth'.",
    "Simple commands such as buka Notepad, buka YouTube, alt-tab, ketik text, volume turun, list/count/activate/close browser tabs, reload, back, and forward must remain invoke-desktop.",
    "Browser strategy hierarchy is deterministic tab API first, DOM/UI Automation second, keyboard shortcut third, and vision/mouse only as a visual fallback. Never route ordinary tab management to invoke-computer.",
    "Return request-clarification with a short natural Indonesian reply when it is clearly a desktop request but a required target or value is genuinely missing.",
    "Never infer consent merely from conversation context. Never turn a hypothetical statement or question about capability into an action.",
    "Supported tool.action pairs are exactly: applications.open; browser.open_url; browser.list_tabs; browser.get_active_tab; browser.find_tabs; browser.activate_tab; browser.close_tab; browser.close_tabs; browser.reload; browser.back; browser.forward; keyboard.type_text; keyboard.hotkey; clipboard.copy_text; clipboard.set_clipboard; clipboard.read_clipboard; windows.focus; windows.minimize; windows.maximize; windows.restore; windows.close; media.volume_up; media.volume_down; media.set_volume; media.mute; media.play_pause; media.next; media.previous; filesystem.open_folder; filesystem.open_file; filesystem.exists; filesystem.list_folder; filesystem.delete; terminal.open; system.shutdown; system.restart.",
    "Do not invent any other tool or action. Do not produce arbitrary shell commands.",
    "For applications.open, normalize the app name to a lowercase dash-separated target, for example Brave Browser becomes brave-browser and Visual Studio Code becomes visual-studio-code.",
    "For browser.open_url, use an explicit URL from the user or the configured known websites. Do not guess an unknown website address.",
    "For browser tab actions use exactly one deterministic selector: hostname for known sites/domains, title for a human tab name, tabId for a known id, URL for an exact/origin match, or active=true for 'tab ini'. Use close_tabs for all or an explicit count and set limit for the requested count. Use close_tab for one match.",
    "For keyboard.type_text and clipboard writes, preserve the user's explicit content exactly. Do not rewrite dictated text.",
    "Shortcut mappings: alt-tab = ALT,TAB; copy = CTRL,C; paste = CTRL,V; save = CTRL,S; undo = CTRL,Z; redo = CTRL,Y; close window = ALT,F4.",
    "The supported media volume actions control Windows master volume. An app name may merely identify where the music is playing: requests such as 'naikin volume music di Brave' and 'set volume musik yang jalan di Brave jadi 80 persen' map to media.volume_up and media.set_volume respectively.",
    "When the user specifies an absolute percentage, use media.set_volume with integer level from 0 through 100. For example, 'volume naik 80%' means set_volume level 80, not 80 volume-up key presses.",
    "Treat a request as application-specific mixer control only when the user explicitly says words such as 'khusus Brave', 'volume Brave-nya saja', 'Volume Mixer', or 'jangan ubah volume Windows'. That separate mixer control is unsupported; use request-clarification to explain that only master volume is currently available.",
    "Use safe permission for all supported actions except filesystem.delete, system.shutdown, and system.restart, which must use destructive permission.",
    "Destructive requests may still be classified because the router will require strong confirmation. Never claim they already ran.",
    "Use only the parameters required by the selected action. Set every irrelevant target, path, url, hostname, title, tabId, active, limit, match, text, level, or keys field to null.",
    "Resolve 'project ini' to the active project path when a supported action requires a path.",
    "For invoke-computer, request must be null, computerGoal must preserve the user's complete goal, and reply must be empty.",
    "For all other routes computerGoal must be null. For no-match, request must be null and reply must be empty. For request-clarification, request must be null and reply must be non-empty.",
    "Return exactly the supplied JSON schema.",
    "",
    `Active project: ${activeProject}`,
    `Active project path: ${activeProjectPath}`,
    `Configured websites: ${JSON.stringify(websites)}`,
    `Recent conversation: ${JSON.stringify(recentConversation)}`,
    "",
    `User message: ${input}`,
  ].join("\n");
}

export function validateDesktopIntentResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("Desktop Agent result must be an object.");
  }
  if (!ROUTES.has(result.route)) {
    throw new TypeError(`Unknown Desktop Agent route: ${result.route}`);
  }
  if (typeof result.reply !== "string") {
    throw new TypeError("Desktop Agent result requires a reply string.");
  }
  if (result.route === "invoke-computer") {
    if (
      result.request !== null ||
      typeof result.computerGoal !== "string" ||
      result.computerGoal.trim() === ""
    ) {
      throw new TypeError("Desktop Agent produced an invalid computer goal.");
    }
    return;
  }
  if (result.route === "invoke-desktop") {
    if (!result.request || typeof result.request !== "object" || Array.isArray(result.request)) {
      throw new TypeError("Desktop Agent produced an invalid desktop request.");
    }
    if (result.computerGoal !== null && result.computerGoal !== undefined) {
      throw new TypeError("Desktop Agent attached a computer goal to a desktop route.");
    }
    return;
  }
  if (result.request !== null) {
    throw new TypeError("Desktop Agent attached a request to a non-execution route.");
  }
  if (result.computerGoal !== null && result.computerGoal !== undefined) {
    throw new TypeError("Desktop Agent attached a computer goal to a non-computer route.");
  }
  if (result.route === "no-match" && result.reply !== "") {
    throw new TypeError("Desktop Agent no-match reply must be empty.");
  }
  if (result.route === "request-clarification" && result.reply.trim() === "") {
    throw new TypeError("Desktop Agent clarification reply must be non-empty.");
  }
}

export function compactDesktopRequest(request) {
  if (!request || typeof request !== "object") return null;
  return Object.fromEntries(
    Object.entries(request).filter(([, value]) => value !== null),
  );
}
