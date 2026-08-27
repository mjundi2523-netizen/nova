import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const SET_CLIPBOARD_SCRIPT = `
${POWERSHELL_PAYLOAD}
Set-Clipboard -Value ([string]$payload.text)
`;

const READ_CLIPBOARD_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$value = Get-Clipboard -Raw
if ($null -ne $value) { [Console]::Write([string]$value) }
`;

export class ClipboardTool {
  constructor({ run = runPowerShell } = {}) {
    this.run = run;
  }

  async execute(action, request) {
    if (action === "copy_text" || action === "set_clipboard") {
      await this.run(SET_CLIPBOARD_SCRIPT, { text: request.text });
      return { length: request.text.length };
    }
    if (action === "read_clipboard") {
      const result = await this.run(READ_CLIPBOARD_SCRIPT);
      return { text: result.stdout };
    }
    throw new DesktopToolError(`Unsupported clipboard action: ${action}`);
  }
}
