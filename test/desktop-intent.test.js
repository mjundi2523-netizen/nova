import assert from "node:assert/strict";
import test from "node:test";

import { parseDesktopIntent } from "../src/tools/intent.js";

const context = {
  activeProjectPath: "D:/project/LapakTrackApp",
  websites: {
    youtube: "https://www.youtube.com/",
    tiktok: "https://www.tiktok.com/",
    github: "https://github.com/",
  },
};

test("natural desktop commands become structured safe requests", () => {
  assert.deepEqual(parseDesktopIntent("Nova, buka Notepad.", context), {
    tool: "applications",
    action: "open",
    target: "notepad",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Nova, buka YouTube.", context), {
    tool: "browser",
    action: "open_url",
    url: "https://www.youtube.com/",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Nova, alt-tab.", context), {
    tool: "keyboard",
    action: "hotkey",
    keys: ["ALT", "TAB"],
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Nova, volume turun.", context), {
    tool: "media",
    action: "volume_down",
    permission: "safe",
  });
});

test("dictated type_text content is preserved exactly after the command prefix", () => {
  const request = parseDesktopIntent("Nova, ketik persis: hello Nova.  Besok jam 9!", context);
  assert.equal(request.tool, "keyboard");
  assert.equal(request.action, "type_text");
  assert.equal(request.text, "hello Nova.  Besok jam 9!");
});

test("configured project and practical desktop targets resolve without shell commands", () => {
  assert.deepEqual(parseDesktopIntent("Nova, buka VS Code di project ini.", context), {
    tool: "applications",
    action: "open",
    target: "vscode",
    path: "D:/project/LapakTrackApp",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Nova, fokus ke VS Code.", context), {
    tool: "windows",
    action: "focus",
    target: "Code",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Nova, buka Downloads.", context), {
    tool: "filesystem",
    action: "open_folder",
    path: "Downloads",
    permission: "safe",
  });
});

test("destructive language is categorized before it can execute", () => {
  assert.deepEqual(parseDesktopIntent("Nova, hapus folder project.", context), {
    tool: "filesystem",
    action: "delete",
    path: "D:/project/LapakTrackApp",
    permission: "destructive",
  });
  assert.deepEqual(parseDesktopIntent("Nova, matiin PC ini.", context), {
    tool: "system",
    action: "shutdown",
    permission: "destructive",
  });
  assert.deepEqual(parseDesktopIntent("Nova, restart komputer.", context), {
    tool: "system",
    action: "restart",
    permission: "destructive",
  });
});

test("non-desktop conversation is left for Nova's existing architecture", () => {
  assert.equal(parseDesktopIntent("Menurut lu arsitektur ini bagus nggak?", context), null);
  assert.equal(parseDesktopIntent("Buka PR ini dan jelaskan perubahannya.", context), null);
});

test("browser tab management uses the deterministic fast path", () => {
  assert.deepEqual(parseDesktopIntent("Tutup 3 tab YouTube yang sedang terbuka di Chrome.", context), {
    tool: "browser",
    action: "close_tabs",
    hostname: "youtube.com",
    limit: 3,
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Tutup semua tab YouTube.", context), {
    tool: "browser",
    action: "close_tabs",
    hostname: "youtube.com",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Berapa tab GitHub yang terbuka?", context), {
    tool: "browser",
    action: "find_tabs",
    hostname: "github.com",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Pindah ke tab Gmail.", context), {
    tool: "browser",
    action: "activate_tab",
    title: "Gmail",
    match: "contains",
    permission: "safe",
  });
  assert.deepEqual(parseDesktopIntent("Tutup tab ini.", context), {
    tool: "browser",
    action: "close_tab",
    active: true,
    permission: "safe",
  });
});
