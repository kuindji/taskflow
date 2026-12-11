# Section 3: Shared stdio JSON-RPC client and Codex app-server driver (`codex`)

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §3 ("Codex app-server driver").

**Goal:** Build a reusable newline-delimited JSON-RPC stdio client (`JsonRpcStdioClient`) supporting both Codex's omitted-`jsonrpc` envelope and ACP's `"jsonrpc": "2.0"` envelope, then implement `CodexAppServerDriver` validated against schemas generated via `codex app-server generate-json-schema --experimental`, with separate encoders for command/file approvals, permission grants, and user input, consistent policy application across `thread/start`, `thread/resume`, and `turn/start`, live `setConfig`, and `CODEX_HOME` isolation.

## Task 1: Shared `JsonRpcStdioClient`

- [ ] `packages/backend/src/services/sdk/jsonrpc-stdio.ts` (new):
  - Reusable transport shared by `CodexAppServerDriver` (this section) and `AcpDriver` (Section 4).
  - Options include `includeJsonRpcHeader: boolean` (`false` for Codex app-server, `true` for ACP). Incoming reader accepts frames with or without `"jsonrpc": "2.0"`.
  - Spawns child process via injectable `spawn` (default `Bun.spawn` with `stdin: "pipe"`, `stdout: "pipe"`, `stderr: "pipe"`), recording child PID + start time for `process-stopper.ts`.
  - LF-delimited JSONL reader on stdout (never `readline`): 64 MiB max line length, dispatches responses (`id` + `result`/`error`), server-to-client requests (`id` + `method`), and notifications (`method` without `id`).
  - Drains stderr into a bounded 8 KiB ring buffer included in exit diagnostics.
  - Exposes `request<T>(method, params, opts?)`, `notify(method, params?)`, `close()` (closes stdin, waits briefly, stops process tree via `process-stopper.ts`), `pid`, and `onExit(cb)`.
- [ ] Write `packages/backend/src/services/sdk/__tests__/jsonrpc-stdio.test.ts` covering split UTF-8 frames, U+2028/U+2029 inside strings, >64 MiB rejection, frames with and without `"jsonrpc": "2.0"`, bidirectional request/response, and unexpected exit diagnostics.

## Task 2: Generate experimental Codex schemas & implement `CodexAppServerDriver`

- [ ] Run `codex app-server generate-json-schema --experimental --out <scratch>` during implementation (recording the exact generating `codex --version` string in metadata) to capture the authoritative schemas for `initialize`, `thread/start`, `thread/resume`, `turn/start`, `turn/interrupt`, `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/requestUserInput`, and `serverRequest/resolved`. Commit the relevant extracted JSON schemas under `packages/backend/src/services/sdk/__tests__/fixtures/codex-schemas.json` so tests validate encoded requests and approval responses directly against the real schemas.
- [ ] `packages/backend/src/services/sdk/codex-driver.ts` (new):
  - Implement `SdkSessionDriver` for `agentType: "codex"` with injectable `createRpcClient`.
  - Resolve `codex` via `Bun.which("codex", { PATH: buildShellPath() })`; spawn `[codexBin, "app-server", "-c", "thread_unload_delay_secs=0"]` with `includeJsonRpcHeader: false`.
  - Environment: `PATH` from `buildShellPath()`, Taskflow session env (carrying Section 1's scoped `sdk-agent` `TASKFLOW_API_TOKEN`), and `CODEX_HOME = ctx.accountHomeDir` (applied identically on start AND resume).
  - Handshake: `initialize` (`{ clientInfo: { name: "taskflow", version }, capabilities: { experimentalApi: true } }`) -> `initialized` notification.
  - Explicit policy placement across lifecycle calls (verified against `codex-schemas.json`):
    - Helper `codexApprovalsReviewer(opts)`: returns `"user"` whenever `approvalPolicy` is interactive (`"untrusted"` or `"on-request"`) and `!dangerouslyBypassApprovalsAndSandbox`, so Codex `0.177.1` routes approval requests to Taskflow instead of `auto_review`.
    - `thread/start`: `cwd`, `model`, `sandbox`, `approvalPolicy`, `approvalsReviewer`, `developerInstructions: ctx.systemPrompt`. Report `threadId` via `callbacks.onNativeSessionId(threadId)`.
    - `thread/resume`: `threadId: ctx.nativeSessionId`, `cwd`, plus schema-supported policy fields (`sandbox`, `approvalPolicy`, `approvalsReviewer`, `model`; auto-unarchive if needed).
    - `turn/start`: `threadId`, `input: [{ type: "text", text }]`, effective `model`, `effort` (`reasoningEffort`), `approvalPolicy`, `approvalsReviewer`, `sandboxPolicy` (reflecting initial launch options + any live `setConfig` overrides from the composer!).
  - `setConfig(patch)`: updates active `model`, `reasoningEffort`, `approvalPolicy`, `sandbox`, emits `session.config_changed`, and applies the updated config on the next `turn/start`.
  - `interrupt({ force })`: sends `turn/interrupt` (`{ threadId, turnId }`) with 10 s timeout; `force: true` kills via `rpc.close()`.
  - Separate response encoders matched against `codex-schemas.json`:
    - `item/commandExecution/requestApproval` & `item/fileChange/requestApproval` -> `{ decision: "accept" | "acceptForSession" | "decline" }`.
    - `item/permissions/requestApproval` -> `{ permissions: grantedPermissions, scope: "turn" | "session" }` on allow (`allow_once` -> `"turn"`, `allow_session` -> `"session"`) or `{ permissions: {} }` on deny.
    - `item/tool/requestUserInput` -> schema-verified `{ answers }`.
  - Notifications: map `turn/started`, `turn/completed`, `item/started`, `item/completed`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/plan/delta`, `turn/plan/updated`, `thread/tokenUsage/updated`, `error`, AND `serverRequest/resolved`.
- [ ] Register `CodexAppServerDriver` in `packages/backend/src/index.ts`.

## Task 3: Unit tests

- [ ] Write `packages/backend/src/services/sdk/__tests__/codex-driver.test.ts` validating encoded outgoing requests and approval responses against `codex-schemas.json`:
  - `initialize` (`experimentalApi: true`) -> `initialized` -> `thread/start` -> `turn/start` -> streaming deltas -> `turn/completed` + token usage.
  - Distinct schema-validated encoders for command approval, file-change approval, permission grant (`{ permissions, scope }`), and `requestUserInput` (`{ answers }`), plus `serverRequest/resolved`.
  - `CODEX_HOME`, `approvalsReviewer: "user"` (for interactive `on-request` / `untrusted` policy), and launch policy verified on `thread/start`, `thread/resume`, AND `turn/start`.
  - Live `setConfig` updates reach the next `turn/start` and emit `session.config_changed`.
  - `turn/interrupt` and `force: true` cleanup.

## Verification & commit

```bash
bun test packages/backend/src/services/sdk/__tests__/jsonrpc-stdio.test.ts
bun test packages/backend/src/services/sdk/__tests__/codex-driver.test.ts
bun run --filter @taskflow/backend typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(backend): add stdio JSON-RPC client and Codex app-server driver`
