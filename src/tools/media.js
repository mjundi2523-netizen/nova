import { DesktopToolError } from "./router.js";
import { WindowsInput } from "./keyboard.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const MEDIA_KEYS = Object.freeze({
  volume_up: 0xAF,
  volume_down: 0xAE,
  mute: 0xAD,
  play_pause: 0xB3,
  next: 0xB0,
  previous: 0xB1,
});

const SET_MASTER_VOLUME_SCRIPT = `${POWERSHELL_PAYLOAD}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace NovaDesktopAudio {
  internal enum EDataFlow { Render, Capture, All }
  internal enum ERole { Console, Multimedia, Communications }

  [ComImport]
  [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  internal class MMDeviceEnumeratorComObject { }

  [ComImport]
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice device);
  }

  [ComImport]
  [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDevice {
    int Activate(ref Guid interfaceId, int classContext, IntPtr activationParams,
      [MarshalAs(UnmanagedType.IUnknown)] out object instance);
  }

  [ComImport]
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out uint channelCount);
    int SetMasterVolumeLevel(float levelDb, Guid eventContext);
    int SetMasterVolumeLevelScalar(float level, Guid eventContext);
    int GetMasterVolumeLevel(out float levelDb);
    int GetMasterVolumeLevelScalar(out float level);
  }

  public static class MasterVolume {
    public static float Set(float level) {
      IMMDeviceEnumerator enumerator = null;
      IMMDevice device = null;
      object endpointObject = null;
      try {
        enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(
          EDataFlow.Render, ERole.Multimedia, out device));
        Guid interfaceId = typeof(IAudioEndpointVolume).GUID;
        Marshal.ThrowExceptionForHR(device.Activate(
          ref interfaceId, 23, IntPtr.Zero, out endpointObject));
        var endpoint = (IAudioEndpointVolume)endpointObject;
        float previousLevel;
        Marshal.ThrowExceptionForHR(endpoint.GetMasterVolumeLevelScalar(out previousLevel));
        Marshal.ThrowExceptionForHR(endpoint.SetMasterVolumeLevelScalar(level, Guid.Empty));
        return previousLevel;
      } finally {
        if (endpointObject != null && Marshal.IsComObject(endpointObject)) Marshal.ReleaseComObject(endpointObject);
        if (device != null && Marshal.IsComObject(device)) Marshal.ReleaseComObject(device);
        if (enumerator != null && Marshal.IsComObject(enumerator)) Marshal.ReleaseComObject(enumerator);
      }
    }
  }
}
'@
$previousLevel = [NovaDesktopAudio.MasterVolume]::Set(([single]$payload.level / 100.0))
[PSCustomObject]@{
  previousLevel = [Math]::Round(([double]$previousLevel * 100))
  level = [int]$payload.level
} | ConvertTo-Json -Compress
`;

export class MediaTool {
  constructor({ input = new WindowsInput(), run = runPowerShell } = {}) {
    this.input = input;
    this.run = run;
  }

  async execute(action, request = {}) {
    if (action === "set_volume") {
      const execution = await this.run(SET_MASTER_VOLUME_SCRIPT, { level: request.level });
      const output = execution.stdout?.trim();
      const details = output ? JSON.parse(output) : {};
      return {
        action,
        level: request.level,
        previousLevel: Number.isInteger(details.previousLevel)
          ? details.previousLevel
          : null,
      };
    }
    const key = MEDIA_KEYS[action];
    if (!key) throw new DesktopToolError(`Unsupported media action: ${action}`);
    await this.input.hotkey([key]);
    return { action };
  }
}
