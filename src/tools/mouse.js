import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const MOUSE_SCRIPT = `
${POWERSHELL_PAYLOAD}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$source = @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class NovaMouseInput {
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  static void Send(INPUT input) {
    INPUT[] inputs = new INPUT[] { input };
    if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) != 1) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
  static INPUT Mouse(int dx, int dy, uint data, uint flags) { INPUT input = new INPUT(); input.type = 0; input.U.mi.dx = dx; input.U.mi.dy = dy; input.U.mi.mouseData = data; input.U.mi.dwFlags = flags; return input; }
  public static int[] Bounds() { return new int[] { GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79) }; }
  public static int[] Position() { POINT point; if (!GetCursorPos(out point)) throw new System.ComponentModel.Win32Exception(); return new int[] { point.X, point.Y }; }
  public static void MoveAbsolute(int x, int y) {
    int[] b = Bounds(); if (x < b[0] || y < b[1] || x >= b[0] + b[2] || y >= b[1] + b[3]) throw new ArgumentOutOfRangeException("point");
    int nx = b[2] <= 1 ? 0 : (int)Math.Round((x - b[0]) * 65535.0 / (b[2] - 1));
    int ny = b[3] <= 1 ? 0 : (int)Math.Round((y - b[1]) * 65535.0 / (b[3] - 1));
    Send(Mouse(nx, ny, 0, 0x0001 | 0x8000 | 0x4000));
  }
  public static void MoveRelative(int dx, int dy) { Send(Mouse(dx, dy, 0, 0x0001)); }
  static uint[] ButtonFlags(string button) {
    if (button == "left") return new uint[] { 0x0002, 0x0004 };
    if (button == "right") return new uint[] { 0x0008, 0x0010 };
    if (button == "middle") return new uint[] { 0x0020, 0x0040 };
    throw new ArgumentException("Unsupported mouse button.");
  }
  public static void ButtonDown(string button) { Send(Mouse(0, 0, 0, ButtonFlags(button)[0])); }
  public static void ButtonUp(string button) { Send(Mouse(0, 0, 0, ButtonFlags(button)[1])); }
  public static void Click(string button, int count) { for (int i = 0; i < count; i++) { ButtonDown(button); ButtonUp(button); if (i + 1 < count) Thread.Sleep(100); } }
  public static void Scroll(int delta) { Send(Mouse(0, 0, unchecked((uint)delta), 0x0800)); }
  public static void Drag(int x, int y, int toX, int toY, string button, int durationMs) {
    MoveAbsolute(x, y); Thread.Sleep(50); ButtonDown(button);
    try { int steps = Math.Max(2, Math.Min(60, durationMs / 16)); for (int i = 1; i <= steps; i++) { double p = i / (double)steps; MoveAbsolute((int)Math.Round(x + (toX - x) * p), (int)Math.Round(y + (toY - y) * p)); Thread.Sleep(Math.Max(1, durationMs / steps)); } }
    finally { ButtonUp(button); }
  }
}
'@
Add-Type -TypeDefinition $source
try { [void][NovaMouseInput]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }
$action = [string]$payload.action
switch ($action) {
  'get_position' { $p = [NovaMouseInput]::Position(); [PSCustomObject]@{ x = $p[0]; y = $p[1] } | ConvertTo-Json -Compress; exit }
  'move_absolute' { [NovaMouseInput]::MoveAbsolute([int]$payload.x, [int]$payload.y) }
  'move_relative' { [NovaMouseInput]::MoveRelative([int]$payload.dx, [int]$payload.dy) }
  'click' { [NovaMouseInput]::Click([string]$payload.button, 1) }
  'double_click' { [NovaMouseInput]::Click([string]$payload.button, 2) }
  'right_click' { [NovaMouseInput]::Click('right', 1) }
  'middle_click' { [NovaMouseInput]::Click('middle', 1) }
  'scroll' { [NovaMouseInput]::Scroll([int]$payload.delta) }
  'drag' { [NovaMouseInput]::Drag([int]$payload.x, [int]$payload.y, [int]$payload.toX, [int]$payload.toY, [string]$payload.button, [int]$payload.durationMs) }
  default { throw "Unsupported mouse action: $action" }
}
$p = [NovaMouseInput]::Position()
[PSCustomObject]@{ action = $action; x = $p[0]; y = $p[1] } | ConvertTo-Json -Compress
`;

export class MouseTool {
  constructor({ run = runPowerShell } = {}) {
    this.run = run;
  }

  async execute(action, request) {
    try {
      const result = await this.run(MOUSE_SCRIPT, {
        action,
        x: request.x ?? 0,
        y: request.y ?? 0,
        dx: request.dx ?? 0,
        dy: request.dy ?? 0,
        toX: request.toX ?? 0,
        toY: request.toY ?? 0,
        button: request.button || "left",
        delta: request.delta ?? 0,
        durationMs: request.durationMs ?? 350,
      }, { timeoutMs: 10_000 });
      return JSON.parse(result.stdout.trim() || "{}");
    } catch (error) {
      if (/ArgumentOutOfRangeException|out of range|point/iu.test(error.message)) {
        throw new DesktopToolError("Mouse coordinates are outside the Windows virtual desktop.", {
          code: "mouse_out_of_bounds",
        });
      }
      throw error;
    }
  }
}
