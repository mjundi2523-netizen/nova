import { stat } from "node:fs/promises";

import { DesktopToolError } from "./router.js";
import { launchDetached } from "./windows-native.js";

export class TerminalTool {
  constructor({ filesystem, launch = launchDetached } = {}) {
    this.filesystem = filesystem;
    this.launch = launch;
  }

  async execute(action, request) {
    if (action !== "open") {
      throw new DesktopToolError(`Unsupported terminal action: ${action}`);
    }
    const cwd = this.filesystem.resolvePath(request.path || "project");
    const entry = await stat(cwd).catch(() => null);
    if (!entry?.isDirectory()) {
      throw new DesktopToolError(`Terminal folder could not be found: ${request.path || "project"}`, {
        code: "path_not_found",
        statusCode: 404,
      });
    }
    try {
      const launched = await this.launch("wt.exe", ["-d", cwd]);
      return { path: cwd, terminal: "Windows Terminal", pid: launched.pid ?? null };
    } catch {
      const launched = await this.launch("powershell.exe", ["-NoExit"], { cwd });
      return { path: cwd, terminal: "PowerShell", pid: launched.pid ?? null };
    }
  }
}
