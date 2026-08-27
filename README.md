# Nova

Nova v0.3 is a local, voice-first companion with coding and safe Windows desktop
control. You talk to Nova (Conversation Agent), a dedicated Desktop Agent
interprets requests to operate Windows, and a separate Coder (Agent 2) works in
the configured repository through the installed Codex CLI. Local desktop
intents are translated into validated tool requests and never into
model-generated shell strings.

For visual or multi-step tasks, a separate Computer Agent receives temporary
screenshots and bounded Windows UI Automation context. A Computer Controller
runs one action at a time, captures the result again, and stops only when the
goal is verified, blocked, cancelled, or reaches a configured safety limit.

Everything runs on `127.0.0.1`. The browser handles the interface, microphone,
and audio playback; the trusted Node.js backend owns Codex, optional cloud TTS,
and repository access.

## Included in v0.3

- Natural typed conversation through a separate read-only Nova agent.
- Explicit `read-only` versus `modify` Coder authorization.
- RAM-only conversation context for follow-ups such as `yang tadi`, `lanjut`,
  and `fix aja`.
- Multiple isolated chat sessions with create, switch, and delete controls.
- Explicit Auto, Conversation, and Work interaction modes with lightweight
  intent detection and natural spoken mode commands.
- A browser interface showing the active project, Conversation/Coder settings,
  Desktop activity, and the Desktop Agent metadata on routed actions.
- Runtime model controls backed by the installed Codex model catalog.
- A visible, one-task Coder override that resets after use.
- Free push-to-talk speech recognition with the browser Web Speech API.
- TTS provider failover: Cartesia, then ElevenLabs, then free browser
  `speechSynthesis`.
- Schema-constrained results from the Conversation, Desktop, and Coder agents.
- Local-only HTTP API, bounded request bodies, and restrictive browser headers.
- No OpenAI API key, database, or cloud deployment. Cloud voice credentials are
  optional; browser speech remains credential-free.
- Structured Windows desktop tools for application and website launching,
  exact text input, approved hotkeys, clipboard access, window management,
  media keys, safe filesystem navigation, and opening a terminal.
- SAFE / WRITE / PRIVILEGED / DESTRUCTIVE permission categories, strong
  confirmation for sensitive requests, and no destructive filesystem adapter.
- A compact Desktop status/last-action block in the existing HUD and a redacted
  local audit log at `.nova/desktop-actions.log`.
- Real virtual-desktop and active-window PNG capture with automatic cleanup in
  `.nova/runtime/screens`.
- Windows UI Automation inspection/invoke/focus/value/select tools, `SendInput`
  mouse movement/click/scroll/drag tools, and safe system/process visibility.
- A dedicated image-capable Computer Agent and bounded perceive â†’ act â†’
  observe â†’ verify loop with cancellation and per-step permission gates.
- A compact Computer HUD block showing state, step, current action, Cancel, and
  independent model/effort settings.

## Runtime defaults

| Role | Model | Effort | Purpose |
| --- | --- | --- | --- |
| Nova / Conversation Agent | GPT-5.6-Terra | Medium | Conversation and engineering intent translation |
| Desktop Agent | GPT-5.6-Luna | Low | Natural-language Windows action routing |
| Computer Agent | GPT-5.6-Terra | Medium | Visual one-step planning and verification |
| Coder / Agent 2 | GPT-5.6-Sol | Medium | Repository engineering work |

The exact model IDs and effort choices are validated against
`codex debug models` at runtime. Nova never changes the user's global Codex
configuration.

## Requirements

- Windows with Node.js 20 or newer and Git for Desktop Control. The existing
  conversation/coder layer remains portable to macOS and Linux.
- Codex CLI installed and logged in with a ChatGPT account that has Codex
  access.
- Chrome or another browser that exposes Web Speech recognition for voice
  input. Typed input remains available if recognition is unsupported.
- Microphone permission for `http://127.0.0.1:4310` when using push-to-talk.

## Install and run

```powershell
cd D:\project\Nova
npm install
npm run dev
```

Cloud TTS is optional. To use free-tier Cartesia or ElevenLabs credits, copy
`.env.example` to `.env` and fill the provider key and voice ID there. Nova
loads `.env` only in the local backend; the file is Git-ignored and its values
are never included in browser responses.

Open:

```text
http://127.0.0.1:4310
```

The server prints the exact URL when it is ready. Keep that terminal open.

## Normal workflow

1. Type a message or press **Talk** and speak.
2. Nova answers directly unless you clearly ask Coder to inspect or change the
   repository.
3. Inspection language such as `cek`, `investigate`, or `jangan ubah file`
   produces a read-only task.
4. Modification requires an explicit request such as `fix`, `implement`, or
   `ubah`.
5. Nova keeps Coder's full structured result on screen and reads one complete,
   conversational work summary aloud when **Voice reply** is enabled.

Clear desktop commands use a fast local parser. Less rigid wording is sent to
the dedicated Desktop Agent, which semantically translates it to the same
structured tool contract. A matched desktop request resolves to Work Mode and
never invokes Coder:

```text
Nova, buka Notepad.
Nova, ketik persis: hello Nova.
Nova, alt-tab.
Nova, buka YouTube.
Nova, fokus ke VS Code.
Nova, volume turun.
Nova, bisa tolong naikin volume music di Brave?
Nova, buka Downloads.
```

The `type_text` payload preserves the dictated content after the command prefix.
On Windows it uses a short-lived clipboard paste internally and restores the
previous clipboard data immediately afterward.

## Desktop Control

The local path is:

```text
speech recognition -> InteractionLayer -> fast local parser
                   -> browser tab intent -> deterministic Chrome bridge
                                         -> list/match/exact action/verify
                                      \-> Desktop Agent semantic fallback
                   -> validated request -> permission gate
                   -> Windows tool adapter -> local PC

visual/multi-step intent -> Computer Controller -> screenshot + bounded UIA
                         -> Computer Agent -> one validated action
                         -> permission gate -> tool -> observe again
```

Supported actions include the v0.2 fast path plus:

- `applications.open` for configured aliases plus applications discovered from
  Windows App Paths, Start Menu shortcuts, and `Get-StartApps`/UWP AppsFolder;
- `browser.open_url` for HTTP(S) URLs and known sites;
- `browser.list_tabs`, `get_active_tab`, `find_tabs`, `activate_tab`,
  `close_tab`, `close_tabs`, `reload`, `back`, and `forward` through the user's
  existing Chrome profile;
- `keyboard.type_text` and approved `keyboard.hotkey` combinations;
- `clipboard.copy_text`, `set_clipboard`, and `read_clipboard`;
- `windows.focus`, `minimize`, `maximize`, `restore`, and `close`;
- stepwise or absolute (0–100%) Windows master volume, mute, play/pause, next,
  and previous media controls;
- open/check/list local files and folders without delete, rename, or move;
- open Windows Terminal or PowerShell in a validated folder, without running an
  arbitrary command.
- shut down or restart Windows only after an exact destructive confirmation.
- `screen.capture_desktop`, `capture_active_window`, display metadata, and cursor
  position across the Windows virtual desktop;
- mouse absolute/relative movement, click variants, scroll, and drag through
  Win32 `SendInput` with virtual-screen coordinate normalization;
- bounded UI Automation inspection, semantic find/focus/invoke/set/select;
- safe OS/resource information and process listing/details.

Installed applications such as Brave, Spotify, Word, Discord, or Windows Camera
normally need no manual alias:

```text
Nova, buka Brave.
Nova, buka Windows Camera.
```

Configured aliases still take precedence and remain useful for portable apps
that are not registered with Windows and have no Start Menu shortcut.

Power commands always use a two-turn flow:

```text
Nova, matiin PC ini.
Nova: Ini destructive... bilang persis “konfirmasi matikan pc”.
User: konfirmasi matikan pc
```

“Full access” does not create an arbitrary command-execution endpoint. Nova
still routes every action through a finite schema and permission category.

Known URLs use direct navigation. Deterministic tab operations use the local
Nova Browser Bridge in the user's existing Chrome profile, so Nova never starts
Chrome with a replacement `--user-data-dir`. The action hierarchy is native
tool, structured browser API, DOM/UIA, keyboard, then vision+mouse fallback.
Complex in-page DOM automation remains separate from tab management.

### Connect Chrome tab control

Chrome tab enumeration requires the included Manifest V3 companion extension:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select
   `D:\project\Nova\extensions\nova-browser`.
4. Keep Nova running on `http://127.0.0.1:4310`.

Nova's localhost UI holds the authenticated poll; the extension relays only a
fixed tab-command set to Chrome. There is no arbitrary JavaScript, DevTools, or
shell endpoint. The Desktop HUD reports whether browser direct control is
connected.

Example:

```text
Suruh coder cek package.json dan jelaskan project ini. Jangan ubah file.
```

## Settings

The sidebar controls Nova, Computer, and Coder runtime defaults for the current server
session. The **Next coder task** control applies only once and does not persist.
Natural setting requests work too:

```text
Nova, coder pake high buat task ini aja.
Mulai sekarang coder pake Sol medium.
Balikin coder ke default.
```

Interaction mode defaults to **Auto**. Auto resolves discussion, explanation,
opinion, and follow-up questions to Conversation Mode; clear execution intent
resolves to Work Mode. The HUD can pin either mode until it is changed again.
Natural commands work too:

```text
Nova, masuk conversation mode.
Work mode.
Balik auto.
```

The compact session bar above the transcript can create, switch, or delete chat
sessions. Each session keeps its own conversation, interaction mode, settings,
and previous Coder context. Sessions live in RAM only and reset when the Nova
server restarts.

## Project configuration

The configured project is owned by `config/nova.json`:

```json
{
  "activeProject": "lapaktrack-app",
  "projects": {
    "lapaktrack-app": "D:/project/LapakTrackApp"
  }
}
```

Nova does not scan the machine or guess project paths.

Desktop aliases live in the same file. Each alias resolves only its configured
executable candidates; an unknown application returns a natural error instead
of falling back to a shell command. `%LOCALAPPDATA%`-style environment variables
are expanded inside configured executable candidates.

## Development checks

```powershell
npm test
npm run check
npm run models
```

One desktop command can be exercised through the local diagnostic entry point:

```powershell
npm run desktop -- "Nova, buka Notepad."
```

The direct Phase 1 bridge remains available for diagnostics:

```powershell
npm run bridge -- run --task examples/read-only-task.json
```

## Voice notes

- Speech recognition language is `id-ID` and accepts mixed Indonesian/English
  technical vocabulary as provided by the browser recognizer.
- Nova Core preserves the full canonical response. The Interaction Layer keeps
  Conversation responses complete and selects a concise Work summary before
  TTS. The speech formatter only removes screen-only syntax; it never limits
  sentence or paragraph count.
- TTS ranks installed voices dynamically. It prefers a natural/neural
  Indonesian voice, then another Indonesian voice, then an English fallback.
  The selected voice is visible and changeable in runtime controls, and the
  choice is remembered in the browser without hardcoding a machine-specific
  voice name.
- Playback uses a calm baseline (`rate` 0.92, `pitch` 1.02, full volume) and
  splits longer speech into lossless sequential utterances or provider request
  chunks. These values live in `public/speech.js`.
- In Auto mode every spoken reply tries Cartesia first, then ElevenLabs, and
  finally browser SpeechSynthesis. A failed request does not permanently change
  the order, so Cartesia is attempted again on the next reply.
- Cloud synthesis uses backend-only HTTP requests with a 12-second timeout per
  provider. Rate limits, quota errors, invalid voices, malformed audio, and
  provider outages fall through automatically. Audio playback errors can retry
  the next provider.
- The HUD shows the preferred provider, active provider, fallback state, safe
  voice metadata, and quota headers when a provider returns one. Provider keys
  and authorization headers never leave the backend.
- Browser speech recognition availability and quality depend on the local
  browser, OS microphone, permissions, and speech service. Nova reports those
  capabilities in the UI.
- v0.3 deliberately has no wake word, always-listening screen capture, or duplex voice.

## Safety boundary

- Read-only tasks run with Codex `--sandbox read-only`.
- Explicitly approved modifications run with `--sandbox workspace-write`.
- Nova never maps a task to danger-full-access, administrator elevation, force
  push, destructive migration, or production infrastructure changes.
- The server binds to `127.0.0.1` and rejects non-local Host headers.
- Desktop tools have no standalone public or LAN endpoint. They are reachable
  only through Nova's localhost chat flow.
- Tool/action/parameter schemas determine permission; a request cannot lower its
  own permission category.
- Browser commands select exact tab IDs and verify state by enumerating tabs
  again. The tool layer protects `http://127.0.0.1:4310` and
  `http://localhost:4310`; model instructions alone cannot lower this boundary.
- Typed text and clipboard values are never written to the audit log. Only safe
  metadata such as character length is recorded.
- Privileged and destructive requests never run from vague approval. Destructive
  file operations remain unavailable even after confirmation.
- Screenshots are task-scoped runtime artifacts, are never written to the audit
  log or conversation memory, and are deleted after each task.
- Computer tasks log a redacted `decision` and `verification` trace for every
  step. It includes the exact structured action, hotkey, result, and hashed
  before/after window identity, but never screenshot contents or window titles.
  Follow the local trace live with:

  ```powershell
  Get-Content .nova\desktop-actions.log -Tail 80 -Wait
  ```

- Browser-direct responses carry internal `intentMs`, `toolMs`,
  `verificationMs`, and `totalMs` metadata. Visual computer tasks separately
  track screen capture, agent/vision reasoning, action, verification, and total
  time. These timings are not shown in the normal UI.

- A close-action guard stops `Ctrl+W`, `Alt+F4`, or `windows.close` when Nova's
  own localhost control tab is active, unless the user explicitly asks to close
  Nova itself. For requests with an explicit tab count, Nova also refuses to
  send more `Ctrl+W` actions than the requested number.
- Nova does not bypass UAC secure desktop, lock screens, credentials, protected
  sessions, or other Windows security boundaries.

See [the v0.3 verification report](./docs/computer-control-v0.3.md) for the
tested Windows results and current limitations.

See [Plan.md](./Plan.md) for Plan v2 progress and
[IMPLEMENTATION_PROPOSAL.md](./IMPLEMENTATION_PROPOSAL.md) for the verified
Phase 1 foundation.
