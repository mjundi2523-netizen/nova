# Nova v0.1 · Plan v2 implementation record

Source brief: `C:/Users/Jun/Downloads/Plan_v2.md`

Plan v2 supersedes the earlier Phase-1 stopping point. Nova v0.1 is considered
ready only after the browser, voice, two-agent loop, settings, and real
read-only workflow are exercised end to end.

## Product invariants

- Nova is the user's conversational interface; Coder is an internal worker.
- Discussion and investigation do not authorize code modification.
- Coding tasks carry explicit `read-only` or `modify` authorization.
- Use local tools and existing Codex access; do not add paid APIs.
- Keep the browser sandboxed from OS access and bind the backend to localhost.
- Do not silently raise model cost, reasoning effort, privileges, or access.

## Implementation progress

- [x] Phase 0: environment, repository, Codex CLI, auth, and model inspection.
- [x] Phase 1: sandboxed Codex bridge with structured results.
- [x] Phase 2: separate Nova conversation/translation agent and Coder loop.
- [x] Phase 3: RAM-only session context and follow-up state.
- [x] Phase 4: free browser speech synthesis.
- [x] Phase 5: free push-to-talk browser speech recognition.
- [x] Phase 6: local backend, complete browser UI, voice loop wiring, status,
  model controls, and one-task override.
- [x] Final verification: browser inspection, voice capability check, and a real
  read-only Nova → Coder workflow from the browser.

## Verification record (2026-08-21)

- `npm test`: 16/16 tests passed.
- `npm run check`: all application and browser scripts passed syntax checks.
- In-app browser dev-tools verified the desktop layout and a 390 x 844 mobile
  viewport, including the always-visible active project and voice controls.
- A real typed request transitioned through `Thinking` and `Coder working`, ran
  Nova on `gpt-5.6-luna / low`, ran Coder on `gpt-5.6-sol / medium` with the
  `read-only` sandbox, and returned the structured summary to the transcript.
- A follow-up question correctly used RAM-only session context without invoking
  Coder again.
- The target repository's `git status --short` output was identical before and
  after the real read-only run.
- The browser reported STT and TTS available. TTS emitted `Speaking` and returned
  to `Ready`; live microphone capture remains dependent on user permission and
  physical audio input.
- Browser console error/warning log: empty.

## Explicit non-goals retained

No wake word, always-listening audio, paid realtime voice, cloud deployment,
mobile app, authentication system, multi-user support, database, long-term
memory, autonomous planning, broad desktop automation, or production access.
