import { DesktopToolError } from "./router.js";
import { runCommand } from "./windows-native.js";

export class SystemTool {
  constructor({ run = runCommand } = {}) {
    this.run = run;
  }

  async execute(action) {
    const flag = {
      shutdown: "/s",
      restart: "/r",
    }[action];
    if (!flag) throw new DesktopToolError(`Unsupported system action: ${action}`);

    await this.run("shutdown.exe", [flag, "/t", "0"], {
      timeoutMs: 5_000,
      windowsHide: true,
    });
    return { action };
  }
}
