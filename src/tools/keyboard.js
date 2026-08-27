import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const INPUT_SCRIPT = `
${POWERSHELL_PAYLOAD}
$source = @'
using System;
using System.Runtime.InteropServices;

public static class NovaInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public InputUnion U; }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags;
    public uint time; public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags;
    public uint time; public UIntPtr dwExtraInfo;
  }

  [DllImport("user32.dll", SetLastError = true)]
  static extern uint SendInput(uint count, INPUT[] inputs, int size);

  static void Send(INPUT[] inputs) {
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
  }

  public static void Hotkey(ushort[] keys) {
    INPUT[] inputs = new INPUT[keys.Length * 2];
    for (int i = 0; i < keys.Length; i++) {
      inputs[i].type = 1; inputs[i].U.ki.wVk = keys[i];
      int reverse = keys.Length - 1 - i;
      inputs[keys.Length + i].type = 1;
      inputs[keys.Length + i].U.ki.wVk = keys[reverse];
      inputs[keys.Length + i].U.ki.dwFlags = 0x0002;
    }
    Send(inputs);
  }
}
'@
Add-Type -TypeDefinition $source
if ($payload.mode -eq 'text') {
  Add-Type -AssemblyName System.Windows.Forms
  $originalClipboard = [Windows.Forms.Clipboard]::GetDataObject()
  try {
    [Windows.Forms.Clipboard]::SetText([string]$payload.text)
    [NovaInput]::Hotkey([UInt16[]]@(0x11, 0x56))
    Start-Sleep -Milliseconds 150
  } finally {
    if ($null -eq $originalClipboard) {
      [Windows.Forms.Clipboard]::Clear()
    } else {
      [Windows.Forms.Clipboard]::SetDataObject($originalClipboard, $true)
    }
  }
} else {
  [NovaInput]::Hotkey([UInt16[]]$payload.virtualKeys)
}
`;

const VIRTUAL_KEYS = Object.freeze({
  ALT: 0x12,
  CTRL: 0x11,
  SHIFT: 0x10,
  WIN: 0x5B,
  TAB: 0x09,
  ENTER: 0x0D,
  ESC: 0x1B,
  SPACE: 0x20,
  BACKSPACE: 0x08,
  DELETE: 0x2E,
  HOME: 0x24,
  END: 0x23,
  PAGEUP: 0x21,
  PAGEDOWN: 0x22,
  UP: 0x26,
  DOWN: 0x28,
  LEFT: 0x25,
  RIGHT: 0x27,
  F1: 0x70,
  F2: 0x71,
  F3: 0x72,
  F4: 0x73,
  F5: 0x74,
  F6: 0x75,
  F7: 0x76,
  F8: 0x77,
  F9: 0x78,
  F10: 0x79,
  F11: 0x7A,
  F12: 0x7B,
  A: 0x41,
  C: 0x43,
  F: 0x46,
  L: 0x4C,
  N: 0x4E,
  P: 0x50,
  R: 0x52,
  S: 0x53,
  T: 0x54,
  V: 0x56,
  W: 0x57,
  X: 0x58,
  Y: 0x59,
  Z: 0x5A,
});

export class WindowsInput {
  constructor({ run = runPowerShell } = {}) {
    this.run = run;
  }

  async typeText(text) {
    await this.run(INPUT_SCRIPT, { mode: "text", text });
  }

  async hotkey(keys) {
    const virtualKeys = keys.map((key) => {
      const value = typeof key === "number" ? key : VIRTUAL_KEYS[key];
      if (!Number.isInteger(value)) {
        throw new DesktopToolError(`Unsupported Windows virtual key: ${key}`);
      }
      return value;
    });
    await this.run(INPUT_SCRIPT, { mode: "hotkey", virtualKeys });
  }
}

export class KeyboardTool {
  constructor({ input = new WindowsInput() } = {}) {
    this.input = input;
  }

  async execute(action, request) {
    if (action === "type_text") {
      await this.input.typeText(request.text);
      return { length: request.text.length };
    }
    if (action === "hotkey") {
      await this.input.hotkey(request.keys);
      return { keys: [...request.keys] };
    }
    throw new DesktopToolError(`Unsupported keyboard action: ${action}`);
  }
}
