# Section 2: Claude Agent SDK driver (`claude`)

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §3 ("Claude Agent SDK driver").

**Goal:** Implement `ClaudeSdkDriver` using a pinned, verified `@anthropic-ai/claude-agent-sdk` pointed at the user's installed `claude` binary, supporting streaming text and adaptive thinking, tool calls, session-scoped `canUseTool` approvals, `AskUserQuestion`, interactive `ExitPlanMode`, account isolation (`CLAUDE_CONFIG_DIR`), Windows native + `.js` shim launching via `executable: "node" | "bun"` + `spawnClaudeCodeProcess`, process-tree force-stop, resume, live model/permission updates, and compiled-binary `query()` smoke tests for both native and JS launcher paths.

## Task 1: Pin dependency and implement executable resolver

- [ ] Add an exact compatible version of `@anthropic-ai/claude-agent-sdk` to `packages/backend/package.json` (`bun add --exact`), verified against the installed `claude` CLI (`2.1.x`). Inspect `bun.lock` to verify no platform-specific Claude binaries are required at runtime because `pathToClaudeCodeExecutable` is always provided.
- [ ] `packages/backend/src/services/sdk/claude-executable.ts` (new):
  - Resolve `claude` via `Bun.which("claude", { PATH: buildShellPath() })`.
  - Adapt the Windows `.cmd`/`.bat`/`.ps1` launcher shim resolver from `t3code` (`apps/server/src/provider/Drivers/ClaudeExecutable.ts`, with MIT attribution comment).
  - Return a typed launch descriptor:
    - `{ kind: "native"; executablePath: string }` for native binaries (`claude`, `claude.exe`).
    - `{ kind: "js"; scriptPath: string; runtimeName: "node" | "bun"; runtimePath: string }` for Windows `.js` entry points (`cli.js`), resolving the absolute runtime path via `Bun.which("node", { PATH })` (falling back to `"bun"`), or failing explicitly with an actionable error if neither exists.
  - Unit test `packages/backend/src/services/sdk/__tests__/claude-executable.test.ts` covering POSIX native, Windows `.cmd` -> `claude.exe`, Windows `.cmd` -> `cli.js` (resolving `runtimeName` + `runtimePath`), and missing runtime error.

## Task 2: Implement `ClaudeSdkDriver`

- [ ] `packages/backend/src/services/sdk/claude-driver.ts` (new):
  - Implement `SdkSessionDriver` for `agentType: "claude"` with injectable `queryFn` and `stopProcessTree` (defaulting to `process-stopper.ts`) for deterministic testing without `mock.module`.
  - Environment construction:
    - Start from `process.env`, set `PATH` via `buildShellPath()`, merge Taskflow session env (carrying Section 1's scoped `sdk-agent` `TASKFLOW_API_TOKEN`, never the master `apiToken`).
    - Scrub inherited `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_EFFORT`, `CLAUDE_EFFORT`, `CLAUDE_AGENT_SDK_VERSION`, `ELECTRON_RUN_AS_NODE`.
    - When `ctx.accountHomeDir` is set, inject `CLAUDE_CONFIG_DIR = ctx.accountHomeDir` (never touch `HOME`).
  - `spawnClaudeCodeProcess` hook & process tracking:
    - For `kind === "js"`: pass SDK option `executable: descriptor.runtimeName` (`"node"` or `"bun"`) and `pathToClaudeCodeExecutable: descriptor.scriptPath`, and inside `spawnClaudeCodeProcess` invoke `descriptor.runtimePath` directly (instead of relying on bare runtime lookup).
    - For `kind === "native"`: pass `pathToClaudeCodeExecutable: descriptor.executablePath`.
    - Record spawned child PID + start time in `spawnClaudeCodeProcess` so `interrupt({ force: true })` and `close()` reliably terminate the full process tree via `process-stopper.ts`.
  - Prompt queue: open an `AsyncIterable<SDKUserMessage>` queue that stays open across multiple turns and closes cleanly on `close()`.
  - Launch options mapping from `ClaudeLaunchOptions`:
    - `cwd`, `sessionId` (new) or `resume: ctx.nativeSessionId` (resume).
    - `model`, `effort`, `permissionMode` (`"manual"` -> `"default"`, `"acceptEdits"`, `"bypassPermissions"` with `allowDangerouslySkipPermissions: true`, `"dontAsk"`, `"plan"`, `"auto"`).
    - `includePartialMessages: true`, `thinking: { type: "adaptive", display: "summarized" }`.
    - `systemPrompt: { type: "preset", preset: "claude_code", append: ctx.systemPrompt }`.
  - Frame normalization:
    - Report `session_id` via `callbacks.onNativeSessionId(id)`.
    - `stream_event`: `content_block_start`, `content_block_delta` (`text_delta` / `thinking_delta`), `content_block_stop`, `message_start` / `message_delta` usage.
    - `assistant` tool-use reconciliation (`Bash`, `Edit`/`Write`/`MultiEdit`/`NotebookEdit`, `Read`, `Glob`/`Grep`, `TodoWrite`, generic `tool_call`); tool results update status/output/exitCode; `result` settles turn & `SdkUsageTotals`.
  - Interactive `canUseTool` handler:
    - `AskUserQuestion`: emit `request.opened` (`kind: "user_input"`), await response raced against `callbackOptions.signal`, return `{ behavior: "allow", updatedInput: { ...input, answers }, toolUseID }`.
    - `ExitPlanMode`: emit `proposed_plan` item (`status: "proposed"`) AND open a pending `approval` request (`requestKind: "plan"`, `options: ["allow_once", "deny"]`). `allow_once` sets `status: "approved"` and returns `{ behavior: "allow", updatedInput: input }`; `deny` sets `status: "rejected"` and returns `{ behavior: "deny", message: reason ?? "User requested changes to the proposed plan." }`.
    - Other tool approvals: filter `suggestions` strictly to `destination === "session"`. Offer `["allow_once", "allow_session", "deny"]` ONLY when filtered session suggestions are non-empty; otherwise offer `["allow_once", "deny"]`. Forward only filtered session suggestions on `allow_session`.
  - Live controls & interrupt:
    - `setConfig`: call `queryRuntime.setModel(...)` and/or `queryRuntime.setPermissionMode(...)`.
    - `interrupt({ force })`: call `queryRuntime.interrupt()` with 10 s timeout; when `force: true`, close `queryRuntime` and kill the recorded child process tree via `process-stopper.ts`.
- [ ] Register `ClaudeSdkDriver` in `packages/backend/src/index.ts`.

## Task 3: Unit tests and compiled-binary `query()` smoke tests

- [ ] Write `packages/backend/src/services/sdk/__tests__/claude-driver.test.ts` with a fake `queryFn`:
  - Multi-turn streaming (`text_delta`, `thinking_delta`, tool calls, `result` usage).
  - `canUseTool` session-scoped filtering (`user`/`project`/`local` stripped; `session` enables `allow_session`).
  - `AskUserQuestion` and `ExitPlanMode` Approve vs Request changes.
  - Native vs JS shim option construction (`executable: "node" | "bun"` + `spawnClaudeCodeProcess` invoking `runtimePath`).
  - Account env (`CLAUDE_CONFIG_DIR` set, `HOME` untouched, `CLAUDECODE` scrubbed); resume passes `resume: nativeSessionId`.
  - `force: true` interrupt kills recorded PID via injected `stopProcessTree`.
- [ ] Compiled-binary `query()` smoke tests:
  - Run `bun run build:backend:bin`.
  - Exercise `query()` from inside the compiled `taskflow-backend` binary against BOTH:
    1. A native stub executable (`#!/bin/sh` / compiled stub) passed via `pathToClaudeCodeExecutable`, AND
    2. A `.js` stub script passed through the `kind === "js"` branch (`executable: "node" | "bun"` + `spawnClaudeCodeProcess` invoking the resolved interpreter path).
  - Verify both complete a real `query()` init/result handshake from the compiled artifact without `cli.js` resolution errors. Clean up temp files afterward.

## Verification & commit

```bash
bun test packages/backend/src/services/sdk/__tests__/claude-executable.test.ts
bun test packages/backend/src/services/sdk/__tests__/claude-driver.test.ts
bun run --filter @taskflow/backend typecheck
bun run build:backend:bin
bun run lint
bun fmt <changed files>
```

Commit message: `feat(backend): add Claude Agent SDK session driver`
