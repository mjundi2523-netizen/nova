import { DesktopToolError } from "./router.js";
import os from "node:os";

import { POWERSHELL_PAYLOAD, runCommand, runPowerShell } from "./windows-native.js";

const RESOURCE_USAGE_SCRIPT = `
${POWERSHELL_PAYLOAD}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$cpu = Get-CimInstance Win32_Processor -ErrorAction Stop | Measure-Object -Property LoadPercentage -Average
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction SilentlyContinue | ForEach-Object {
  [PSCustomObject]@{
    name = [string]$_.DeviceID
    totalBytes = [long]$_.Size
    freeBytes = [long]$_.FreeSpace
    usedBytes = [long]($_.Size - $_.FreeSpace)
  }
})
[PSCustomObject]@{ cpuPercent = [Math]::Round([double]$cpu.Average, 1); disks = $disks } | ConvertTo-Json -Compress -Depth 4
`;

export class SystemTool {
  constructor({ run = runCommand, runPowerShellCommand = runPowerShell } = {}) {
    this.run = run;
    this.runPowerShell = runPowerShellCommand;
  }

  async execute(action) {
    if (action === "get_info") {
      return {
        platform: os.platform(),
        release: os.release(),
        version: os.version(),
        architecture: os.arch(),
        hostname: os.hostname(),
        cpuModel: os.cpus()[0]?.model || null,
        cpuCount: os.cpus().length,
        totalMemoryBytes: os.totalmem(),
        uptimeSeconds: Math.round(os.uptime()),
      };
    }
    if (action === "get_resource_usage") {
      const execution = await this.runPowerShell(RESOURCE_USAGE_SCRIPT, {});
      const windows = JSON.parse(execution.stdout.trim() || "{}");
      return {
        cpuPercent: windows.cpuPercent ?? null,
        memory: {
          totalBytes: os.totalmem(),
          freeBytes: os.freemem(),
          usedBytes: os.totalmem() - os.freemem(),
        },
        disks: Array.isArray(windows.disks)
          ? windows.disks
          : windows.disks ? [windows.disks] : [],
      };
    }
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
