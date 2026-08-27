# Nova Computer Control v0.3 verification

Verified on the local Windows machine on 2026-08-27.

## Implemented path

```text
InteractionLayer
  -> v0.2 deterministic DesktopControl fast path
  -> Desktop Agent `invoke-computer` for visual or multi-step goals
  -> Computer Controller
  -> active-window screenshot + display/cursor + bounded UI Automation
  -> Computer Agent (one structured action)
  -> DesktopToolRouter permission/parameter validation
  -> action
  -> fresh observation and verification
```

Codex CLI support was inspected locally. `codex exec --help` exposes the
official repeatable `--image <FILE>...` input, and the installed catalog reports
`gpt-5.6-terra` as accepting `text,image`. Existing text-only
`executeStructured()` calls remain unchanged; computer vision uses the separate
`executeStructuredWithImages()` method.

## Real Windows results

| Scenario | Result |
| --- | --- |
| Active-window vision | PNG reached Terra; it identified Windows Terminal in a direct test and Task Manager through the full `/api/chat` route. |
| Active-window/UIA context | Returned title, process name/PID, bounds, visible controls, enabled/focused/offscreen/password flags. |
| Notepad visual input | Computer Controller typed exact text `Nova computer test`, captured again, and verified the text was visible. |
| Mouse | Absolute move, left click, scroll down/up, drag, and final cursor position executed on Notepad; UIA verified the editor stayed focused. |
| Multi-step web | Opened YouTube in the default browser, navigated to `tutorial VLAN` results, observed again, and stopped without opening a video or ad. |
| Popup | Opened Task Manager's Create new task dialog; failed semantic invoke attempts were observed; Nova adapted to Escape and verified Task Manager was active again. |
| Cancellation | Cancellation during a live Codex planning turn aborted it in about 1.1 seconds; zero desktop actions executed afterward. |
| Permission boundary | A requested shutdown paused with `confirmation-required` and exact phrase `konfirmasi matikan pc`; the task was cancelled and no shutdown command ran. |
| System/process visibility | Read Windows release, CPU/RAM/disk usage, and bounded process metadata. |
| v0.2 fast path | Notepad launch, exact typing, Alt-Tab (active window changed), volume down/up, VS Code launch, and graceful unknown-app failure returned through `invoke-desktop`. |
| Browser tab fast path | Enumerated three real YouTube tabs in the existing Chrome profile, closed all three with one `browser.close_tabs` action, and programmatically verified YouTube `3 → 0`, Nova `1 → 1`, and unrelated tabs `5 → 5`. Total close latency was 164.86 ms; no Computer Agent, screenshot, or `Ctrl+W` action ran. |
| Runtime/HUD | `npm run dev` served v0.3 on `127.0.0.1:4310`; browser DOM QA verified Computer state/step, Cancel, and Terra Medium controls without redesigning the orb UI. |

Automated verification: `npm run check` passed and `npm test` passed 121 tests.
The audit tail contained tool/action/status metadata and typed lengths, but no
screenshot paths or visual contents. The runtime screenshot directory was empty
after task cleanup.

## Current limitations

- The test machine had one 1920x1080 display. Virtual-desktop origins, negative
  coordinates, DPI awareness, and `MOUSEEVENTF_VIRTUALDESK` are implemented, but
  a physical multi-monitor layout was not available for manual verification.
- Nova preserves the existing browser profile by using the Windows default
  browser and then UIA/vision. A Nova-owned Playwright/CDP DOM connection to an
  already-open, logged-in browser is not implemented yet. Complex pages can
  therefore be less reliable than native browser DOM automation.
- UI Automation coverage depends on what each application exposes. The
  controller falls back to keyboard or vision-guided mouse actions when a
  semantic pattern is missing.
- UAC secure desktop, Windows lock screen, credential prompts, protected
  sessions, and OS security boundaries are intentionally not bypassed.
- Screenshot capture is on-demand during an active computer task only. There is
  no always-watching mode.
