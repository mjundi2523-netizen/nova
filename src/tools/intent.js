import { DESKTOP_PERMISSIONS } from "./router.js";

const DEFAULT_WEBSITES = Object.freeze({
  youtube: "https://www.youtube.com/",
  tiktok: "https://www.tiktok.com/",
  github: "https://github.com/",
});

const APPLICATION_ALIASES = Object.freeze({
  notepad: "notepad",
  notes: "notepad",
  chrome: "chrome",
  "google chrome": "chrome",
  vscode: "vscode",
  "vs code": "vscode",
  "visual studio code": "vscode",
  calculator: "calculator",
  kalkulator: "calculator",
});

const WINDOW_TARGET_ALIASES = Object.freeze({
  vscode: "Code",
  "vs code": "Code",
  "visual studio code": "Code",
  chrome: "chrome",
  "google chrome": "chrome",
  notepad: "notepad",
});

const WINDOW_ACTIONS = Object.freeze({
  fokus: "focus",
  focus: "focus",
  minimize: "minimize",
  minimalkan: "minimize",
  maximize: "maximize",
  maksimalkan: "maximize",
  restore: "restore",
  pulihkan: "restore",
  tutup: "close",
  close: "close",
});

const MEDIA_ACTIONS = [
  [/^(?:volume\s+)?(?:naik|naikkan|up)$/iu, "volume_up"],
  [/^(?:volume\s+)?(?:turun|turunkan|down)$/iu, "volume_down"],
  [/^(?:mute|matikan suara|toggle mute)$/iu, "mute"],
  [/^(?:pause|play|play\s*\/\s*pause|lanjutkan musik)$/iu, "play_pause"],
  [/^(?:next|lagu berikutnya|media berikutnya)$/iu, "next"],
  [/^(?:previous|sebelumnya|lagu sebelumnya)$/iu, "previous"],
];

const HOTKEYS = [
  [/^(?:alt[ -]?tab|ganti (?:aplikasi|window))$/iu, ["ALT", "TAB"]],
  [/^(?:copy|salin)$/iu, ["CTRL", "C"]],
  [/^(?:paste|tempel)$/iu, ["CTRL", "V"]],
  [/^(?:save|simpan)$/iu, ["CTRL", "S"]],
  [/^(?:undo|batalkan)$/iu, ["CTRL", "Z"]],
  [/^(?:redo)$/iu, ["CTRL", "Y"]],
  [/^(?:close window|tutup window|tutup jendela)$/iu, ["ALT", "F4"]],
];

export function parseDesktopIntent(input, {
  activeProjectPath,
  websites = DEFAULT_WEBSITES,
  applicationAliases = Object.keys(APPLICATION_ALIASES),
} = {}) {
  if (typeof input !== "string" || input.trim() === "") return null;
  const command = stripNovaPrefix(input).trim();
  const matchable = stripEnding(command);

  if (/^(?:matikan|matiin|shutdown)(?:\s+(?:pc|komputer|windows|laptop|device|ini|gue|gua|saya|aku|sekarang))*$/iu.test(matchable)) {
    return request("system", "shutdown", DESKTOP_PERMISSIONS.DESTRUCTIVE);
  }
  if (/^(?:restart|reboot|nyalakan ulang)(?:\s+(?:pc|komputer|windows|laptop|device|ini|gue|gua|saya|aku|sekarang))*$/iu.test(matchable)) {
    return request("system", "restart", DESKTOP_PERMISSIONS.DESTRUCTIVE);
  }

  const destructive = matchable.match(/^(?:hapus|delete)\s+(?:(?:folder|file)\s+)?(.+)$/iu);
  if (destructive) {
    return request("filesystem", "delete", DESKTOP_PERMISSIONS.DESTRUCTIVE, {
      path: resolveSpokenProject(destructive[1], activeProjectPath),
    });
  }

  const typed = command.match(/^(?:ketik|type|tulis)(?:\s+persis(?:\s+ini)?|\s+ini)?\s*(?::|-)\s*([\s\S]+)$/iu) ||
    command.match(/^(?:ketik|type)\s+([\s\S]+)$/iu);
  if (typed) {
    return request("keyboard", "type_text", DESKTOP_PERMISSIONS.SAFE, {
      text: typed[1],
    });
  }

  const clipboardRead = /^(?:clipboard(?:\s+(?:gue|saya|aku))?\s+(?:isinya apa|apa isinya)|(?:baca|read)\s+clipboard)$/iu;
  if (clipboardRead.test(matchable)) {
    return request("clipboard", "read_clipboard", DESKTOP_PERMISSIONS.SAFE);
  }
  const clipboardWrite = command.match(/^(?:copy|salin|set)(?:\s+text)?\s+([\s\S]+?)\s+(?:ke|to)\s+clipboard[.!?]?$/iu);
  if (clipboardWrite) {
    return request("clipboard", "copy_text", DESKTOP_PERMISSIONS.SAFE, {
      text: clipboardWrite[1],
    });
  }

  for (const [pattern, keys] of HOTKEYS) {
    if (pattern.test(matchable)) {
      return request("keyboard", "hotkey", DESKTOP_PERMISSIONS.SAFE, { keys });
    }
  }
  for (const [pattern, action] of MEDIA_ACTIONS) {
    if (pattern.test(matchable)) {
      return request("media", action, DESKTOP_PERMISSIONS.SAFE);
    }
  }

  const windowMatch = matchable.match(/^(fokus|focus|minimize|minimalkan|maximize|maksimalkan|restore|pulihkan|tutup|close)(?:\s+(?:window|jendela))?(?:\s+(?:ke|to))?\s+(.+)$/iu);
  if (windowMatch) {
    return request("windows", WINDOW_ACTIONS[windowMatch[1].toLowerCase()], DESKTOP_PERMISSIONS.SAFE, {
      target: normalizeWindowTarget(windowMatch[2]),
    });
  }

  const openFolder = matchable.match(/^(?:buka|open)\s+(?:(?:folder|directory)\s+)?(downloads|unduhan|documents|dokumen|desktop|project(?:\s+ini)?)$/iu);
  if (openFolder) {
    return request("filesystem", "open_folder", DESKTOP_PERMISSIONS.SAFE, {
      path: resolveSpokenProject(openFolder[1], activeProjectPath),
    });
  }
  const explicitFolder = command.match(/^(?:buka|open)\s+(?:folder|directory)\s+([\s\S]+)$/iu);
  if (explicitFolder) {
    return request("filesystem", "open_folder", DESKTOP_PERMISSIONS.SAFE, {
      path: explicitFolder[1].replace(/[.!?]$/u, ""),
    });
  }
  const openFile = command.match(/^(?:buka|open)\s+file\s+([\s\S]+)$/iu);
  if (openFile) {
    return request("filesystem", "open_file", DESKTOP_PERMISSIONS.SAFE, {
      path: openFile[1].replace(/[.!?]$/u, ""),
    });
  }
  const exists = matchable.match(/^(?:file|folder|path)\s+(.+?)\s+(?:ada|exists)(?:\s+(?:nggak|gak|tidak))?$/iu);
  if (exists) {
    return request("filesystem", "exists", DESKTOP_PERMISSIONS.SAFE, {
      path: resolveSpokenProject(exists[1], activeProjectPath),
    });
  }
  const listFolder = matchable.match(/^(?:list|daftar|lihat isi|isi)\s+(?:folder\s+)?(.+)$/iu);
  if (listFolder) {
    return request("filesystem", "list_folder", DESKTOP_PERMISSIONS.SAFE, {
      path: resolveSpokenProject(listFolder[1], activeProjectPath),
    });
  }
  const terminal = matchable.match(/^(?:buka|open)\s+(?:terminal|powershell)(?:\s+(?:di|in)\s+(.+))?$/iu);
  if (terminal) {
    return request("terminal", "open", DESKTOP_PERMISSIONS.SAFE, {
      ...(terminal[1] ? { path: resolveSpokenProject(terminal[1], activeProjectPath) } : {}),
    });
  }

  const openTarget = matchable.match(/^(?:buka|open|launch)\s+(?:website\s+|situs\s+)?(.+)$/iu);
  if (!openTarget) return null;
  const spokenTarget = removePoliteSuffix(openTarget[1]);
  const websiteKey = spokenTarget.toLowerCase();
  const website = websites[websiteKey];
  if (website) {
    return request("browser", "open_url", DESKTOP_PERMISSIONS.SAFE, { url: website });
  }
  if (/^https?:\/\//iu.test(spokenTarget)) {
    return request("browser", "open_url", DESKTOP_PERMISSIONS.SAFE, { url: spokenTarget });
  }

  const projectApp = spokenTarget.match(/^(.+?)\s+(?:di|in)\s+project\s+ini$/iu);
  const explicitApplication = /^aplikasi\s+/iu.test(spokenTarget);
  const applicationName = projectApp ? projectApp[1] : spokenTarget.replace(/^aplikasi\s+/iu, "");
  const applicationAlias = normalizeApplicationAlias(applicationName);
  const configuredAliases = new Set(applicationAliases.map((item) => normalizeApplicationAlias(item)));
  if (!explicitApplication && !configuredAliases.has(applicationAlias)) {
    return null;
  }
  return request("applications", "open", DESKTOP_PERMISSIONS.SAFE, {
    target: applicationAlias,
    ...(projectApp && activeProjectPath ? { path: activeProjectPath } : {}),
  });
}

export function normalizeConfirmation(value) {
  return stripEnding(stripNovaPrefix(String(value || "")))
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

export function isConfirmationCancellation(value) {
  return /^(?:batal|batalkan|cancel|jangan|nggak jadi|gak jadi)$/iu.test(normalizeConfirmation(value));
}

function request(tool, action, permission, fields = {}) {
  return { tool, action, ...fields, permission };
}

function stripNovaPrefix(value) {
  return value.replace(/^\s*(?:hey\s+)?nova\s*[,.:;-]?\s*/iu, "");
}

function stripEnding(value) {
  return value.trim().replace(/[.!?]+$/u, "").trim();
}

function removePoliteSuffix(value) {
  return value.replace(/\s+(?:dong|ya|please|tolong)$/iu, "").trim();
}

function normalizeApplicationAlias(value) {
  const normalized = value.toLowerCase().trim().replace(/\s+/gu, " ");
  if (APPLICATION_ALIASES[normalized]) return APPLICATION_ALIASES[normalized];
  return normalized
    .normalize("NFKD")
    .replace(/[^a-z0-9._ -]/gu, "")
    .replace(/[ _]+/gu, "-")
    .replace(/^-+|-+$/gu, "") || "unknown";
}

function normalizeWindowTarget(value) {
  const normalized = removePoliteSuffix(value).trim();
  return WINDOW_TARGET_ALIASES[normalized.toLowerCase()] || normalized;
}

function resolveSpokenProject(value, activeProjectPath) {
  return /^(?:folder\s+)?project(?:\s+ini)?$/iu.test(value.trim()) && activeProjectPath
    ? activeProjectPath
    : value.trim();
}
