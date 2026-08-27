import { DesktopToolError } from "./router.js";
import { launchDetached } from "./windows-native.js";

export class BrowserTool {
  constructor({ launch = launchDetached } = {}) {
    this.launch = launch;
  }

  async execute(action, request) {
    if (action !== "open_url") {
      throw new DesktopToolError(`Unsupported browser action: ${action}`);
    }
    const launched = await this.launch(
      "rundll32.exe",
      ["url.dll,FileProtocolHandler", request.url],
    );
    return { url: request.url, pid: launched.pid ?? null };
  }
}
