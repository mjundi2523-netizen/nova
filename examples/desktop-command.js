#!/usr/bin/env node

import { loadConfig } from "../src/config.js";
import { NovaSession } from "../src/core/session.js";
import { createDesktopControl } from "../src/tools/desktop-control.js";

const input = process.argv.slice(2).join(" ").trim();
if (!input) {
  process.stderr.write('Usage: npm run desktop -- "Nova, buka Notepad."\n');
  process.exitCode = 1;
} else {
  try {
    const config = await loadConfig();
    if (!config.desktop.enabled) throw new Error("Desktop Control is disabled in config/nova.json.");
    const desktopControl = createDesktopControl(config);
    const session = new NovaSession(config);
    const result = await desktopControl.handleInput(input, session);
    if (!result) throw new Error("The input was not recognized as a desktop command.");
    process.stdout.write(`${JSON.stringify({
      reply: result.reply,
      action: result.action,
      desktopResult: result.desktopResult,
      desktop: desktopControl.snapshot(),
    }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Desktop command failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
