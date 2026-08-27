import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const WINDOW_SCRIPT = `
${POWERSHELL_PAYLOAD}
$source = @'
using System;
using System.Runtime.InteropServices;
public static class NovaWindows {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint source, uint target, bool attach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr handle);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr handle);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr handle, bool altTab);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr handle);
  public static void ReleaseForegroundLock() {
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 0x0002, UIntPtr.Zero);
  }
}
'@
Add-Type -TypeDefinition $source
$target = [string]$payload.target
if ([string]::IsNullOrWhiteSpace($target)) {
  $handle = [NovaWindows]::GetForegroundWindow()
  $process = Get-Process | Where-Object { $_.MainWindowHandle -eq $handle } | Select-Object -First 1
} else {
  $process = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and
    ($_.ProcessName.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
     $_.MainWindowTitle.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0)
  } | Sort-Object StartTime -Descending | Select-Object -First 1
  if ($null -eq $process) { throw "Window not found: $target" }
  $handle = $process.MainWindowHandle
}
if ($handle -eq [IntPtr]::Zero) { throw "No active desktop window was found." }
switch ([string]$payload.action) {
  'focus'    {
    [void][NovaWindows]::ShowWindowAsync($handle, 9)
    $foregroundHandle = [NovaWindows]::GetForegroundWindow()
    [uint32]$foregroundPid = 0
    [uint32]$targetPid = 0
    $foregroundThread = [NovaWindows]::GetWindowThreadProcessId($foregroundHandle, [ref]$foregroundPid)
    $targetThread = [NovaWindows]::GetWindowThreadProcessId($handle, [ref]$targetPid)
    $attached = $foregroundThread -ne $targetThread -and [NovaWindows]::AttachThreadInput($foregroundThread, $targetThread, $true)
    try {
      [void][NovaWindows]::BringWindowToTop($handle)
      $focused = [NovaWindows]::SetForegroundWindow($handle)
      [void][NovaWindows]::SetFocus($handle)
    } finally {
      if ($attached) { [void][NovaWindows]::AttachThreadInput($foregroundThread, $targetThread, $false) }
    }
    if (-not $focused) {
      $shell = New-Object -ComObject WScript.Shell
      $focused = $shell.AppActivate($process.Id)
    }
    if (-not $focused) {
      [NovaWindows]::ReleaseForegroundLock()
      $focused = [NovaWindows]::SetForegroundWindow($handle)
    }
    if (-not $focused) {
      [void][NovaWindows]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0, 0x0043)
      $focused = [NovaWindows]::SetForegroundWindow($handle)
      [void][NovaWindows]::SetWindowPos($handle, [IntPtr](-2), 0, 0, 0, 0, 0x0043)
    }
    if (-not $focused) {
      [NovaWindows]::SwitchToThisWindow($handle, $true)
    }
    Start-Sleep -Milliseconds 120
    $foregroundPid = 0
    [void][NovaWindows]::GetWindowThreadProcessId([NovaWindows]::GetForegroundWindow(), [ref]$foregroundPid)
    if ($foregroundPid -ne $process.Id) { throw "Windows did not grant foreground focus to: $target" }
  }
  'minimize' {
    [void][NovaWindows]::ShowWindow($handle, 6)
    Start-Sleep -Milliseconds 100
    if (-not [NovaWindows]::IsIconic($handle)) { throw "Window did not minimize: $target" }
  }
  'maximize' {
    [void][NovaWindows]::ShowWindow($handle, 3)
    Start-Sleep -Milliseconds 100
    if (-not [NovaWindows]::IsZoomed($handle)) { throw "Window did not maximize: $target" }
  }
  'restore'  {
    [void][NovaWindows]::ShowWindow($handle, 9)
    Start-Sleep -Milliseconds 100
    if ([NovaWindows]::IsIconic($handle) -or [NovaWindows]::IsZoomed($handle)) { throw "Window did not restore: $target" }
  }
  'close'    { [void][NovaWindows]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  default    { throw "Unsupported window action." }
}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Write(($process | Select-Object ProcessName, MainWindowTitle | ConvertTo-Json -Compress))
`;

export class WindowsTool {
  constructor({ run = runPowerShell } = {}) {
    this.run = run;
  }

  async execute(action, request) {
    try {
      const result = await this.run(WINDOW_SCRIPT, {
        action,
        target: request.target || "",
      });
      return JSON.parse(result.stdout || "{}");
    } catch (error) {
      if (/window not found/iu.test(error.message)) {
        throw new DesktopToolError(`Window could not be found: ${request.target}`, {
          code: "window_not_found",
          statusCode: 404,
        });
      }
      if (/did not grant foreground focus/iu.test(error.message)) {
        throw new DesktopToolError(`Windows denied focus for: ${request.target}`, {
          code: "window_focus_denied",
          statusCode: 409,
        });
      }
      throw error;
    }
  }
}
