import { DesktopToolError } from "./router.js";
import { POWERSHELL_PAYLOAD, runPowerShell } from "./windows-native.js";

const UIA_SCRIPT = `
${POWERSHELL_PAYLOAD}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$source = @'
using System;
using System.Runtime.InteropServices;
public static class NovaUiaNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
'@
Add-Type -TypeDefinition $source

function Convert-NovaElement($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    [PSCustomObject]@{
      name = [string]$element.Current.Name
      automationId = [string]$element.Current.AutomationId
      controlType = ([string]$element.Current.ControlType.ProgrammaticName).Replace('ControlType.', '')
      className = [string]$element.Current.ClassName
      processId = [int]$element.Current.ProcessId
      enabled = [bool]$element.Current.IsEnabled
      focused = [bool]$element.Current.HasKeyboardFocus
      offscreen = [bool]$element.Current.IsOffscreen
      isPassword = [bool]$element.Current.IsPassword
      bounds = [PSCustomObject]@{ left = [int]$rect.Left; top = [int]$rect.Top; width = [int]$rect.Width; height = [int]$rect.Height }
    }
  } catch { $null }
}

function Get-NovaRoot {
  $handle = [NovaUiaNative]::GetForegroundWindow()
  if ($handle -eq [IntPtr]::Zero) { throw 'No active window is available.' }
  $root = [Windows.Automation.AutomationElement]::FromHandle($handle)
  if ($null -eq $root) { throw 'Active window is not exposed through UI Automation.' }
  $root
}

function Find-NovaElements($root) {
  $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
  $results = New-Object System.Collections.Generic.List[object]
  $elements = New-Object System.Collections.Generic.List[object]
  $needleName = [string]$payload.name
  $needleId = [string]$payload.automationId
  $needleType = [string]$payload.controlType
  $match = [string]$payload.match
  $scanLimit = [Math]::Min($all.Count, 800)
  for ($i = 0; $i -lt $scanLimit -and $results.Count -lt [int]$payload.maxResults; $i++) {
    $element = $all.Item($i)
    try {
      $name = [string]$element.Current.Name
      $id = [string]$element.Current.AutomationId
      $type = ([string]$element.Current.ControlType.ProgrammaticName).Replace('ControlType.', '')
      $nameOk = [string]::IsNullOrWhiteSpace($needleName) -or (($match -eq 'exact' -and $name.Equals($needleName, [StringComparison]::OrdinalIgnoreCase)) -or ($match -ne 'exact' -and $name.IndexOf($needleName, [StringComparison]::OrdinalIgnoreCase) -ge 0))
      $idOk = [string]::IsNullOrWhiteSpace($needleId) -or $id.Equals($needleId, [StringComparison]::OrdinalIgnoreCase)
      $typeOk = [string]::IsNullOrWhiteSpace($needleType) -or $type.Equals($needleType, [StringComparison]::OrdinalIgnoreCase)
      if ($nameOk -and $idOk -and $typeOk) { $elements.Add($element); $results.Add((Convert-NovaElement $element)) }
    } catch { }
  }
  [PSCustomObject]@{ elements = $elements; results = $results }
}

$root = Get-NovaRoot
$action = [string]$payload.action
if ($action -eq 'inspect_active_window') {
  $rootInfo = Convert-NovaElement $root
  $processName = try { (Get-Process -Id $rootInfo.processId -ErrorAction Stop).ProcessName } catch { $null }
  $rootInfo | Add-Member -NotePropertyName title -NotePropertyValue $rootInfo.name
  $rootInfo | Add-Member -NotePropertyName process -NotePropertyValue $processName
  $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
  $controls = New-Object System.Collections.Generic.List[object]
  $scanLimit = [Math]::Min($all.Count, 500)
  for ($i = 0; $i -lt $scanLimit -and $controls.Count -lt [int]$payload.maxResults; $i++) {
    $info = Convert-NovaElement $all.Item($i)
    if ($null -ne $info -and -not $info.offscreen -and ($info.name -or $info.automationId -or $info.controlType -in @('Edit','Button','ListItem','TabItem','MenuItem','CheckBox','ComboBox'))) { $controls.Add($info) }
  }
  [PSCustomObject]@{ activeWindow = $rootInfo; controls = $controls; truncated = $controls.Count -ge [int]$payload.maxResults } | ConvertTo-Json -Compress -Depth 6
  exit
}

$found = Find-NovaElements $root
if ($action -eq 'find') {
  [PSCustomObject]@{ count = $found.results.Count; controls = $found.results } | ConvertTo-Json -Compress -Depth 6
  exit
}
if ($found.elements.Count -eq 0) { throw 'UI Automation target was not found.' }
if ($found.elements.Count -gt 1) { throw 'UI Automation selector is ambiguous.' }
$target = $found.elements[0]
switch ($action) {
  'focus' { $target.SetFocus() }
  'invoke' {
    $pattern = $null
    if (-not $target.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { throw 'Target does not support InvokePattern.' }
    ([Windows.Automation.InvokePattern]$pattern).Invoke()
  }
  'set_value' {
    if ($target.Current.IsPassword) { throw 'Nova will not set password controls through UI Automation.' }
    $pattern = $null
    if (-not $target.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { throw 'Target does not support ValuePattern.' }
    if (([Windows.Automation.ValuePattern]$pattern).Current.IsReadOnly) { throw 'Target value is read-only.' }
    ([Windows.Automation.ValuePattern]$pattern).SetValue([string]$payload.value)
  }
  'select' {
    $pattern = $null
    if (-not $target.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { throw 'Target does not support SelectionItemPattern.' }
    ([Windows.Automation.SelectionItemPattern]$pattern).Select()
  }
  default { throw "Unsupported UI Automation action: $action" }
}
[PSCustomObject]@{ action = $action; target = (Convert-NovaElement $target) } | ConvertTo-Json -Compress -Depth 5
`;

export class UiAutomationTool {
  constructor({ run = runPowerShell, defaultNodeLimit = 80 } = {}) {
    this.run = run;
    this.defaultNodeLimit = defaultNodeLimit;
  }

  async execute(action, request = {}) {
    try {
      const result = await this.run(UIA_SCRIPT, {
        action,
        name: request.name || "",
        automationId: request.automationId || "",
        controlType: request.controlType || "",
        match: request.match || "contains",
        value: request.value || "",
        maxResults: request.maxResults || this.defaultNodeLimit,
      }, { timeoutMs: 15_000 });
      return JSON.parse(result.stdout.trim() || "{}");
    } catch (error) {
      if (/target was not found/iu.test(error.message)) {
        throw new DesktopToolError("UI Automation target was not found.", {
          code: "uia_target_not_found",
          statusCode: 404,
        });
      }
      if (/selector is ambiguous/iu.test(error.message)) {
        throw new DesktopToolError("UI Automation selector matched more than one control.", {
          code: "uia_ambiguous_target",
          statusCode: 409,
        });
      }
      throw error;
    }
  }
}
