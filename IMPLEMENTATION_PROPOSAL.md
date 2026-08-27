# Nova v0.1 - verified Phase 1 foundation

> Historical note: Plan v2 now mandates the complete v0.1 application. This
> document records the bridge foundation that the browser-and-voice app builds
> upon; current run instructions live in `README.md`.

## Scope

This milestone proves one path only:

```text
Nova Node process
  -> provider-independent CodingAgent
  -> Codex CLI non-interactive process
  -> configured local Git repository
  -> schema-constrained result returned to Nova
```

Voice, the conversation agent, browser UI, persistent memory, broad PC tools,
and paid APIs are intentionally outside this phase.

## Environment findings

- Windows host with Node.js 24.16.0, npm 11.13.0, and Git 2.54.0.
- Codex CLI 0.147.0 is installed and authenticated with the existing ChatGPT
  account.
- The local model catalog exposes `gpt-5.6-sol` with `low`, `medium`, `high`,
  `xhigh`, `max`, and `ultra` reasoning efforts.
- The global Codex configuration currently selects Sol with `xhigh`. Nova does
  not modify that file; it explicitly selects Sol with `medium` for its own
  tasks.
- `D:/project/LapakTrackApp` is the initial configured repository. It already
  contains user-owned untracked files, which Nova must preserve.

## Smallest safe experiment

1. Load a structured coding task containing an instruction, project, and
   `read-only` or `modify` authorization.
2. Resolve the project only from Nova-owned configuration.
3. Validate the requested model and reasoning effort against
   `codex debug models`.
4. Run `codex exec` with an explicit sandbox:
   - `read-only` authorization -> `--sandbox read-only`
   - `modify` authorization -> `--sandbox workspace-write`
5. Pass the prompt over stdin and request a JSON-schema-constrained final
   result. Capture JSONL lifecycle events and the thread ID.
6. Reject malformed results and any result that claims file changes during a
   read-only task.

## Design decisions

- Plain Node.js and built-in modules only. No package installation or separate
  API key is required.
- `CodingAgent` owns provider-neutral task behavior. `CodexProvider` owns CLI
  flags, model discovery, process execution, JSONL parsing, and output schema.
- Every task receives explicit authorization. There is no danger-full-access
  mapping.
- Model and effort overrides are scoped to one task and do not mutate the
  default or global Codex configuration.
- The active project is explicit; Nova does not scan the PC or guess a
  repository.

## Risks and corrected assumptions

- Existing ChatGPT authentication avoids a separate API key, but it is still
  subject to the user's Codex entitlement and usage limits. It is not an
  unlimited free compute guarantee.
- CLI flags, event formats, and the model catalog may evolve. Keeping them in
  one provider adapter limits the impact.
- A model prompt is not a security boundary. The CLI sandbox is the enforced
  boundary; the prompt adds a second, descriptive policy layer.
- Non-interactive tasks can be resumed, but Phase 1 starts independent tasks.
  The returned thread ID is retained in metadata so controlled resume support
  can be added in the conversation phase.
- Process cancellation on Windows is best-effort in this first bridge. A later
  local backend can add stronger process-tree supervision with an explicit
  cancel action.
- A coding process cannot safely infer that discussion authorizes edits. The
  caller must supply `modify` explicitly.

## Exit criteria

- Unit tests prove authorization-to-sandbox mapping, model/effort validation,
  output handling, and temporary overrides.
- A real read-only smoke test returns a structured result from the configured
  repository.
- Repository status before and after the smoke test is unchanged.

## Verification result - 2026-08-20

- Seven unit tests passed.
- Syntax checks passed for every source module.
- Live model discovery returned the five models exposed by the installed CLI.
- A real Sol/Medium read-only task inspected `D:/project/LapakTrackApp` and
  returned a schema-valid result with a Codex thread ID.
- The complete Git status, including untracked files, was identical before and
  after that task.

## CLI references

- [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Codex developer commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli)
