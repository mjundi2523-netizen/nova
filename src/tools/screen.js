import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const SCREEN_SCRIPT = `
${POWERSHELL_PAYLOAD}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$source = @'
using System;
using System.Runtime.InteropServices;
public static class NovaScreenNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
'@
Add-Type -TypeDefinition $source
try { [void][NovaScreenNative]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }

function Get-NovaDisplays {
  @([Windows.Forms.Screen]::AllScreens | ForEach-Object {
    [PSCustomObject]@{
      deviceName = $_.DeviceName
      primary = $_.Primary
      left = $_.Bounds.Left
      top = $_.Bounds.Top
      width = $_.Bounds.Width
      height = $_.Bounds.Height
      workingArea = [PSCustomObject]@{
        left = $_.WorkingArea.Left
        top = $_.WorkingArea.Top
        width = $_.WorkingArea.Width
        height = $_.WorkingArea.Height
      }
    }
  })
}

function Get-NovaCursor {
  $point = New-Object NovaScreenNative+POINT
  if (-not [NovaScreenNative]::GetCursorPos([ref]$point)) { throw 'Unable to read the cursor position.' }
  [PSCustomObject]@{ x = $point.X; y = $point.Y }
}

$action = [string]$payload.action
if ($action -eq 'get_display_info') {
  $virtual = [Windows.Forms.SystemInformation]::VirtualScreen
  [PSCustomObject]@{
    left = $virtual.Left; top = $virtual.Top; width = $virtual.Width; height = $virtual.Height
    displays = @(Get-NovaDisplays)
  } | ConvertTo-Json -Compress -Depth 5
  exit
}
if ($action -eq 'get_cursor_position') {
  Get-NovaCursor | ConvertTo-Json -Compress
  exit
}

if ($action -eq 'capture_desktop') {
  $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
} elseif ($action -eq 'capture_active_window') {
  $handle = [NovaScreenNative]::GetForegroundWindow()
  if ($handle -eq [IntPtr]::Zero) { throw 'No active window is available for capture.' }
  $rect = New-Object NovaScreenNative+RECT
  if (-not [NovaScreenNative]::GetWindowRect($handle, [ref]$rect)) { throw 'Unable to read active window bounds.' }
  $bounds = New-Object Drawing.Rectangle($rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
} else {
  throw "Unsupported screen action: $action"
}
if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'Screen capture bounds are empty.' }

$bitmap = New-Object Drawing.Bitmap($bounds.Width, $bounds.Height, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bounds.Size, [Drawing.CopyPixelOperation]::SourceCopy)
  $bitmap.Save([string]$payload.path, [Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}
[PSCustomObject]@{
  path = [string]$payload.path
  width = $bounds.Width
  height = $bounds.Height
  left = $bounds.Left
  top = $bounds.Top
  capturedAt = [DateTime]::UtcNow.ToString('o')
} | ConvertTo-Json -Compress
`;

export class ScreenTool {
  constructor({
    runtimeDirectory = path.resolve(".nova", "runtime", "screens"),
    maxAgeMs = 15 * 60 * 1000,
    maxFiles = 30,
    run = runPowerShell,
    now = () => Date.now(),
  } = {}) {
    this.runtimeDirectory = path.resolve(runtimeDirectory);
    this.maxAgeMs = maxAgeMs;
    this.maxFiles = maxFiles;
    this.run = run;
    this.now = now;
  }

  async execute(action) {
    if (action === "get_display_info" || action === "get_cursor_position") {
      return this.runJson(action);
    }
    if (action !== "capture_desktop" && action !== "capture_active_window") {
      throw new DesktopToolError(`Unsupported screen action: ${action}`);
    }
    await mkdir(this.runtimeDirectory, { recursive: true });
    await this.cleanup();
    const filePath = path.join(
      this.runtimeDirectory,
      `${new Date(this.now()).toISOString().replace(/[:.]/gu, "-")}-${randomUUID()}.png`,
    );
    try {
      return await this.runJson(action, { path: filePath });
    } catch (error) {
      await unlink(filePath).catch(() => {});
      throw new DesktopToolError(`Screen capture failed: ${error.message}`, {
        code: "screen_capture_failed",
        statusCode: 503,
      });
    }
  }

  async cleanup({ preserve = [] } = {}) {
    await mkdir(this.runtimeDirectory, { recursive: true });
    const preserved = new Set(preserve.map((item) => path.resolve(item)));
    const entries = await readdir(this.runtimeDirectory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".png") continue;
      const filePath = path.join(this.runtimeDirectory, entry.name);
      const details = await stat(filePath).catch(() => null);
      if (details) files.push({ path: filePath, mtimeMs: details.mtimeMs });
    }
    files.sort((left, right) => right.mtimeMs - left.mtimeMs);
    const cutoff = this.now() - this.maxAgeMs;
    await Promise.all(files.map(async (file, index) => {
      if (preserved.has(path.resolve(file.path))) return;
      if (file.mtimeMs < cutoff || index >= this.maxFiles) {
        await unlink(file.path).catch(() => {});
      }
    }));
  }

  async remove(filePath) {
    const resolved = path.resolve(filePath);
    if (!isInside(this.runtimeDirectory, resolved)) {
      throw new DesktopToolError("Screenshot path is outside Nova's runtime directory.");
    }
    await unlink(resolved).catch(() => {});
  }

  async runJson(action, extra = {}) {
    const result = await this.run(SCREEN_SCRIPT, { action, ...extra }, { timeoutMs: 20_000 });
    return JSON.parse(result.stdout.trim() || "{}");
  }
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
