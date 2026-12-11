# Section 4: ACP v1/v2 driver (`opencode`, `kimi`, `antigravity`)

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §3 ("ACP driver").

**Goal:** Implement a capability-driven ACP v1/v2 driver reusing Section 3's `JsonRpcStdioClient` (`includeJsonRpcHeader: true`) for `opencode acp`, `kimi acp`, and `agy acp`, with explicit v1 (`agentCapabilities.loadSession`/`sessionCapabilities`) and v2 (`capabilities.session`, `replayFrom`, `state_update`) codecs, RPC-bounded v1 replay suppression, decoupled instruction-file generation, opaque permission option preservation (`allow_always` vs `allow_session`), workspace-guarded permission handling, and initialize/resume/permission fixtures captured from all three installed CLIs.

## Task 1: Capture CLI protocol fixtures & implement ACP v1/v2 codecs + workspace guard

- [ ] During implementation, run quick isolated probes against the three installed CLIs (`opencode acp`, `kimi acp`, `agy acp`) in a temp dir to capture their `initialize`, `session/new` / resume capability shapes, config option IDs, and permission option shapes as committed test fixtures under `packages/backend/src/services/sdk/__tests__/fixtures/acp-agents.json` (recording CLI versions).
- [ ] `packages/backend/src/services/sdk/acp-protocol.ts` (new):
  - Adapted from `t3code/packages/effect-acp/src/compat.ts` (MIT attribution comment, plain TypeScript, no Effect), with separate v1 and v2 capability/state codecs:
    - `buildInitializeParams(appVersion)`: sends dual v2 (`protocolVersion: 2`, `info`, `capabilities`) and v1 (`clientInfo`, `clientCapabilities`) handshake fields.
    - `parseInitializeResult(raw)`: inspects BOTH v2 (`capabilities.session`, including resume/replay support) and v1 (`agentCapabilities.loadSession`, `agentCapabilities.sessionCapabilities`) capability paths independently of major version.
    - Config setter selector: uses `session/set_config_option` whenever the session returns a matching config option ID (`model`, `thought_level`/`thinking`, `mode`), falling back to `session/set_model` / `session/set_mode` only when absent.
    - `normalizeSessionUpdate(update)`: handles `agent_message_chunk`, `agent_thought_chunk`, `agent_message`, `agent_thought`, `tool_call`, `tool_call_update`, `plan`, `plan_update`, `usage_update`, `current_mode_update`, `config_option_update`, AND v2 `state_update`; preserves v2 replay markers so historical replay updates are filtered cleanly.
    - `normalizePermissionRequest(params)`: preserves each agent's opaque `optionId`s in a `Map<SdkApprovalDecision, string>` per request:
      - `allow_once` -> `"allow_once"`
      - `reject_once` / `reject_always` -> `"deny"`
      - `allow_always` -> `"allow_always"` (NEVER silently relabeled `"allow_session"` unless the agent fixture explicitly guarantees session-only scope!).
- [ ] `packages/backend/src/services/sdk/workspace-guard.ts` (new):
  - `isPathInsideWorkspace(candidatePath: string, workspaceRoot: string): Promise<boolean>` using `realpath` (falling back to nearest existing ancestor's `realpath` for not-yet-created files).

## Task 2: Decouple instruction-file helper & implement `AcpDriver`

- [ ] `packages/backend/src/services/internal-agent-skill.ts`:
  - Factor out pure instruction-file creation (`writeAgentInstructionFile(prefix, content)`) independently of OpenCode's CLI `permission: "allow"` override so `AcpDriver` passes Taskflow's system prompt without bypassing ACP `session/request_permission`.
- [ ] `packages/backend/src/services/sdk/acp-driver.ts` (new):
  - Implement `SdkSessionDriver` parameterized by `agentType: "opencode" | "kimi" | "antigravity"`:
    - Binary lookup via `Bun.which(cliName, { PATH: buildShellPath() })` (`"opencode" | "kimi" | "agy"`), spawned as `[bin, "acp"]` with `includeJsonRpcHeader: true`.
    - Environment: `PATH` from `buildShellPath()`, Taskflow session env (carrying Section 1's scoped `sdk-agent` `TASKFLOW_API_TOKEN`).
    - System prompt injection: native instruction-file / system-context where supported (without permission overrides), plus first-prompt `<taskflow-context>` fallback otherwise.
  - Handshake & session lifecycle:
    - `initialize` -> store parsed v1/v2 capabilities.
    - New session: `session/new` (`{ cwd: ctx.cwd, mcpServers: [] }`) -> capture `acpSessionId` via `callbacks.onNativeSessionId(acpSessionId)` and record returned `configOptions`.
    - Resume:
      - When v2 `session/resume` is advertised: call `session/resume` with `{ sessionId: ctx.nativeSessionId, cwd: ctx.cwd, mcpServers: [] }` (setting `replayFrom` when needed or accepting current-state sync via `state_update` without duplicating Taskflow's `.sdk.jsonl` transcript!).
      - Else when v1 `loadSession` is advertised: set `suppressingLoadReplay = true`, call `session/load` with required `{ sessionId: ctx.nativeSessionId, cwd: ctx.cwd, mcpServers: [] }`, and clear `suppressingLoadReplay = false` ONLY when the `session/load` RPC response resolves.
      - Else throw a clear unsupported-resume error.
  - Config application (startup + `setConfig`): capability-driven selector (`session/set_config_option` by returned option ID, else `session/set_model` / `session/set_mode`).
  - Turns & cancellation (separate v1 vs v2 completion rules):
    - **ACP v1:** `session/prompt` streams `session/update` notifications and resolves its RPC response with `stopReason`, which completes the turn.
    - **ACP v2:** arm the foreground turn state tracker BEFORE sending `session/prompt`! The `session/prompt` RPC response acknowledges prompt insertion, and a `state_update` transitioning to `state: "idle"` (with optional `stopReason` — never block waiting for `stopReason`!) completes foreground turn execution whether it arrives **before** OR **after** the `session/prompt` acknowledgment.
    - `interrupt({ force })`: sends `session/cancel` (10 s timeout; `force: true` kills via `rpc.close()`).
  - Permission handling (`session/request_permission`):
    - Apply `workspace-guard.ts` strictly to client-mediated operations with a known target path.
    - When launch policy enables workspace-scoped auto-approval, auto-approve ONLY when the target path is known AND verified inside `ctx.cwd`; if outside `ctx.cwd` OR unknown (`null`), emit a canonical `approval` request preserving the agent's opaque option IDs (`allow_once`, `allow_always` when offered, `deny`).
- [ ] Register `AcpDriver` instances for `"opencode"`, `"kimi"`, and `"antigravity"` in `packages/backend/src/index.ts`.

## Task 3: Unit tests

- [ ] Write `packages/backend/src/services/sdk/__tests__/acp-protocol.test.ts` validating against `acp-agents.json` fixtures for all three installed agents (`opencode`, `kimi`, `antigravity`), covering v1 vs v2 capability paths (`agentCapabilities` vs `capabilities.session`), `state_update`, and opaque permission option IDs (`allow_always` not mislabeled as `allow_session`).
- [ ] Write `packages/backend/src/services/sdk/__tests__/workspace-guard.test.ts`.
- [ ] Write `packages/backend/src/services/sdk/__tests__/acp-driver.test.ts` with a fake JSON-RPC peer:
  - OpenCode v1 `initialize` -> `session/new` -> `session/set_config_option` (and no `permission: "allow"` injected).
  - v1 `session/load` sends `mcpServers: []` and suppresses replay until the RPC response resolves.
  - v2 `session/resume` handles `replayFrom` / `state_update` cleanly without duplicating history, AND v2 turn completes cleanly when `state_update` `{ state: "idle" }` arrives **either before or after** the `session/prompt` acknowledgment, both with and without `stopReason`.
  - `session/request_permission` prompts user for out-of-workspace or path-unknown requests even when `autoApprove: true`, and replies with the exact opaque `optionId` chosen.
  - `session/cancel` + `force: true` teardown.

## Verification & commit

```bash
bun test packages/backend/src/services/sdk/__tests__/acp-protocol.test.ts
bun test packages/backend/src/services/sdk/__tests__/workspace-guard.test.ts
bun test packages/backend/src/services/sdk/__tests__/acp-driver.test.ts
bun run --filter @taskflow/backend typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(backend): add capability-driven ACP v1/v2 driver for OpenCode, Kimi, and Antigravity`
