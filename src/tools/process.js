import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const PROCESS_SCRIPT = `
${POWERSHELL_PAYLOAD}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$action = [string]$payload.action
if ($action -eq 'list') {
  $limit = [int]$payload.limit
  @(Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First $limit | ForEach-Object {
    [PSCustomObject]@{
      id = $_.Id
      name = $_.ProcessName
      cpuSeconds = if ($null -eq $_.CPU) { $null } else { [Math]::Round([double]$_.CPU, 2) }
      memoryBytes = [long]$_.WorkingSet64
      windowTitle = [string]$_.MainWindowTitle
      responding = [bool]$_.Responding
    }
  }) | ConvertTo-Json -Compress
  exit
}
if ($action -eq 'get') {
  $process = if ([int]$payload.id -gt 0) { Get-Process -Id ([int]$payload.id) -ErrorAction SilentlyContinue } else { Get-Process -Name ([string]$payload.name) -ErrorAction SilentlyContinue | Select-Object -First 1 }
  if ($null -eq $process) { throw 'Process was not found.' }
  [PSCustomObject]@{
    id = $process.Id
    name = $process.ProcessName
    cpuSeconds = if ($null -eq $process.CPU) { $null } else { [Math]::Round([double]$process.CPU, 2) }
    memoryBytes = [long]$process.WorkingSet64
    windowTitle = [string]$process.MainWindowTitle
    responding = [bool]$process.Responding
    startTime = try { $process.StartTime.ToUniversalTime().ToString('o') } catch { $null }
  } | ConvertTo-Json -Compress
  exit
}
throw "Unsupported process action: $action"
`;

export class ProcessTool {
  constructor({ run = runPowerShell } = {}) {
    this.run = run;
  }

  async execute(action, request = {}) {
    try {
      const result = await this.run(PROCESS_SCRIPT, {
        action,
        id: request.id || 0,
        name: request.name || "",
        limit: request.limit || 50,
      });
      const parsed = JSON.parse(result.stdout.trim() || (action === "list" ? "[]" : "{}"));
      return action === "list" && !Array.isArray(parsed) ? [parsed] : parsed;
    } catch (error) {
      if (/Process was not found/iu.test(error.message)) {
        throw new DesktopToolError("Process was not found.", {
          code: "process_not_found",
          statusCode: 404,
        });
      }
      throw error;
    }
  }
}
