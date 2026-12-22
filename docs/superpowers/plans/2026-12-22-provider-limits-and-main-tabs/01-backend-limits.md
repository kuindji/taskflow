# Section 1: Reading limits

## Task 1.1: Shared types and rules

**Files:**
- Create: `packages/shared/src/types/usage-limits.ts`, `packages/shared/src/utils/usage-limits.ts`, `packages/shared/src/utils/usage-limits.test.ts`
- Modify: `packages/shared/src/constants.ts` (add `USAGE_LIMITS_GET: "usage-limits:get"` to `MSG`), `packages/shared/src/index.ts`

**Produces:**

```ts
type UsageLimitAgentType = Extract<AgentType, "claude" | "codex" | "antigravity">;
interface UsageLimitWeekly {
    usedPercent: number; // clamped to 0–100
    resetsAt: string | null; // ISO
    windowMinutes: number;
}
type UsageLimitErrorKind = "signed-out" | "update-required" | "failed";
interface UsageLimitError {
    kind: UsageLimitErrorKind;
    message: string; // one sentence, no trailing time
    retryAt: string | null; // ISO; set only while a longer Claude wait runs
}
interface UsageLimitAccount {
    id: string; // "claude:default", "codex:<accountId>", "antigravity:default"
    agent: UsageLimitAgentType;
    label: string;
    plan: string | null; // "Max", "Pro"
    weekly: UsageLimitWeekly | null;
    readAt: string | null; // when `weekly` was read, ISO
    error: UsageLimitError | null;
}
interface UsageLimitsResponse { accounts: UsageLimitAccount[] }

type UsageBand = "normal" | "warning" | "critical";
interface UsageDayMarker { fraction: number; phase: "past" | "current" | "future" }
interface UsageMeter {
    fill: number; // 0–1
    ghost: number | null; // null when not ahead of fill
    overBudgetFrom: number | null; // today's mark, when fill is past it
    markers: UsageDayMarker[];
}
function usageBand(percent: number): UsageBand;
function usageMeter(weekly: UsageLimitWeekly | null, now: Date): UsageMeter;
function usagePercentLabel(percent: number | null): string; // "61%" or "—"
function usageResetsLabel(resetsAt: string): string; // "resets Sat 21:11"
function usageAsOfLabel(readAt: string): string; // "as of 16:18"
function usageErrorLine(accounts: readonly UsageLimitAccount[]): string | null;
```

Port the maths from `~/Projects/usage-tray/Sources/UsageTrayCore/Pacing.swift` (`compute`, `dayMarkers`, `expectedFraction`) and `UsageTrayApp/Views/Components.swift` (`visibleGhostFraction`, `overBudgetRange`). Weekday names are fixed English; build times from `getDay/getHours/getMinutes`, not `Intl`.

- [ ] **Step 1: Write the failing tests.** Window: `resetsAt` = 2026-12-27T07:00:00Z, `windowMinutes` 10080.
  - `usageBand`: 69.9 → normal, 70 → warning, 89.9 → warning, 90 → critical.
  - `usageMeter` halfway (now 2026-12-23T19:00Z, 32%): `fill` 0.32, `ghost` 0.5, `overBudgetFrom` null, six markers at n/7, phases past×3, current, future×2.
  - Same instant at 55%: `ghost` null and `overBudgetFrom` null (past even pace, still inside today's share).
  - Same instant at 60%: `ghost` null, `overBudgetFrom` ≈ 4/7.
  - On the last day every marker is past and `overBudgetFrom` is null.
  - now ≥ `resetsAt`, or `resetsAt` null: no ghost, no markers, `fill` kept.
  - now before the window starts: ghost is null, first marker is current.
  - At halfway, `usedPercent` 140 → `fill` 1, `ghost` null, six marks; −5 → `fill` 0, `ghost` 0.5, six marks; NaN → `fill` 0; `weekly` null → fill 0 and nothing else.
  - `usagePercentLabel`: 60.6 → "61%", null and NaN → "—", −0.2 → "0%".
  - Labels: build the input from `new Date(2026, 11, 26, 21, 11)`, expect "resets Sat 21:11"; `new Date(2026, 11, 22, 9, 7)` → "as of 09:07".
  - `usageErrorLine`: null for no errors and for signed-out only; two failures → `"Claude: Couldn't read limits. Next try at 17:05 · Codex: Couldn't read limits"`.
- [ ] **Step 2:** `bun test packages/shared/src/utils/usage-limits.test.ts` fails (module missing).
- [ ] **Step 3:** Implement. Messages carry no final period; `usageErrorLine` adds `. Next try at HH:MM` when `retryAt` is set.
- [ ] **Step 4:** The test passes; `bun run typecheck` passes.
- [ ] **Step 5:** Commit `feat(limits): shared weekly limit types and pacing rules`.

## Task 1.2: Shared CLI probe helpers

`withProbeProcess`, `captureCliOutput` and the Codex handshake are private to `runtime-detector.ts`. The readers need them; move, don't copy.

**Files:**
- Create: `packages/backend/src/services/cli-probe.ts`
- Modify: `packages/backend/src/services/runtime-detector.ts`
- Test: existing `packages/backend/tests/services/runtime-detector.test.ts`

**Produces:**

```ts
interface ProbeDeps { /* unchanged, except ProbeProcess gains `pid?: number` and spawn options gain `detached?: boolean` */ }
/** Stops a child and everything it started. Never rejects; takes at most 1 s. */
function stopProbeTree(child: { pid?: number; exited: Promise<unknown>; kill(): void }): Promise<void>;
function captureCliOutput(cmd: string[], opts?: { env?; cwd?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<{ stdout: string; stderr: string; exitCode: number } | null>;
function withProbeProcess<T>(/* unchanged, plus options.waitForExit?: boolean */): Promise<T>;
/** Starts `codex app-server`, does initialize/initialized, then runs `exchange`. */
function withCodexAppServer<T>(
    codexPath: string,
    env: Record<string, string | undefined>,
    deps: ProbeDeps,
    exchange: (request: (method: string, params: Record<string, unknown> | null) => Promise<unknown>) => Promise<T>,
    options?: { timeoutMs?: number; signal?: AbortSignal; waitForExit?: boolean },
): Promise<T>;
function codexAccountStatus(result: unknown): CodexAccountStatus;
```

- [ ] **Step 1:** Move the code, add `cwd` and `signal` to `captureCliOutput`, and make `fetchCodexModels` use `withCodexAppServer`. Existing callers keep their defaults and results. `waitForExit` is off by default, because today's callers must return at the deadline even if a broken launcher never exits; with it on, the helper spawns detached (POSIX) and awaits `stopProbeTree` before it settles.

`stopProbeTree`, on a child spawned `detached: !isWindows()`: SIGTERM to the group (`process.kill(-pid)`), poll the group for up to 500 ms, SIGKILL to the group if it still exists, poll for up to 500 ms more. Watch the group, not the child: the npm Codex launcher starts the real binary as its own child on older Node versions, and can exit before it (reproduced 2026-12-22 with a shell launcher). ESRCH means done. On Windows: `taskkill /PID <pid> /T /F`, then wait for `exited`; share that branch with `stop` in `schedule-condition.ts`. Without a pid (test fakes): `kill()`, then wait for `exited`, at most 1 s.
- [ ] **Step 2: Failing tests** in `packages/backend/tests/services/cli-probe.test.ts`, with real short shell children: a child that closes its output but keeps running makes `captureCliOutput` return null at the timeout, and the child is gone; aborting `signal` does the same at once. Today it waits on `proc.exited` with no limit. A launcher that exits on SIGTERM while its own child ignores it (`trap '' TERM`): both are gone within 1 s of the abort, through `captureCliOutput` and through `withProbeProcess` with `waitForExit`. Let the child install its trap before aborting.
- [ ] **Step 3:** One deadline covers reading and exit; on timeout or abort, await `stopProbeTree`. The new tests and `runtime-detector.test.ts` pass.
- [ ] **Step 4:** Commit `refactor(backend): share the CLI probe helpers`.

## Task 1.3: The three readers

**Files:**
- Create: `packages/backend/src/services/usage-limits/{types,claude-reader,codex-reader,antigravity-reader}.ts` and `packages/backend/tests/services/usage-limits-readers.test.ts`

**Produces:**

```ts
type UsageReadResult =
    | { status: "ok"; plan: string | null; weekly: UsageLimitWeekly | null }
    | { status: "signed-out" }
    | { status: "not-applicable" } // API key, Bedrock, Vertex: no row
    | { status: "update-required"; message: string }
    | { status: "failed"; message: string };
type UsageReader = (env: Record<string, string | undefined>, signal: AbortSignal) => Promise<UsageReadResult>;
function createClaudeReader(deps?): UsageReader;
function createCodexReader(deps?): UsageReader;
function createAntigravityReader(deps?): UsageReader;
```

Readers never throw, and each passes `signal` all the way to its child process: Claude's SDK `abortController`, `withCodexAppServer`'s `signal`, `captureCliOutput`'s `signal`. A reader settles only after its process group is gone or `stopProbeTree` has given up (at most 1 s), and removes its temporary folder after that; this holds after a normal read too. `deps` takes the query function, spawn or capture function, so tests use recorded output.

Reference: t3code `apps/server/src/provider/{claude,codex,antigravity}UsageLimits.ts` and `ClaudeProvider.ts` (`probeClaudeCapabilities`), commit `fadb1847`.

**Claude.** `query()` with a prompt generator that waits for the abort signal and yields nothing; options as in t3code's `buildClaudeCapabilitiesProbeQueryOptions`: `cwd` an empty temporary folder, `settingSources: ["user"]` (sign-in helpers and provider settings live there), `settings: { disableAllHooks: true }`, `allowedTools: []`, `mcpServers: {}`, `strictMcpConfig: true` unless a managed MCP config exists, `persistSession: false`, `env` plus `ENABLE_CLAUDEAI_MCP_SERVERS: "false"`, `CLAUDE_CODE_AUTO_CONNECT_IDE: "0"` and `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1"`, and the executable from `resolveClaudeLaunchDescriptor()` (same `js`/`native` split as `claude-driver.ts`). Await `initializationResult()`, then `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })`, then in `finally` abort and await `stopProbeTree`. Race both SDK calls against `signal`, so an abort reaches `finally` at once instead of waiting for the SDK to reject the open request (the losing promise gets a no-op catch). The SDK's own abort waits 2 s before SIGTERM and 5 s more before SIGKILL, longer than a shutdown allows, so the reader starts the child itself through `spawnClaudeCodeProcess` and keeps its handle, detached like the driver's; export `wrapChildProcess` from `claude-driver.ts` for that. The call was run on 2026-12-22 with `settingSources: []` and took 3.4 s; Step 5 repeats it with these options. Validate the response as unknown data.
  - `seven_day.utilization` is already 0–100. `windowMinutes` 10080. Plan: `subscription_type` with a capital first letter.
  - Decide sign-in first, with t3code's `claudeAuthStatus` rules (`apiKeySource: "none"` means no key): an API key (from `apiKeySource` or an API-key `tokenSource`, as `normalizeClaudeAuthMethod` reads it), or an `apiProvider` that is present and not `firstParty` → `not-applicable`; a missing `apiProvider` means nothing; `tokenSource: "none"` with no key, email or subscription → `signed-out`.
  - Signed in, but limits are unavailable or null (for example a sign-in without the profile scope): `failed`, so a good reading is kept and the longer wait applies.

**Codex.** `withCodexAppServer` with `waitForExit: true`; `account/read` through `codexAccountStatus`: signed-out → `signed-out`; "API key" or "Amazon Bedrock" → `not-applicable`. Then `account/rateLimits/read` with `null`. Use `rateLimitsByLimitId?.codex ?? rateLimits`; ignore a snapshot whose `limitId` is set and not `"codex"`. Weekly is whichever of `primary`/`secondary` has `windowDurationMins` ≥ 10080 and < 43200; when the length is missing, only `secondary` counts as weekly, with `windowMinutes` 10080. `resetsAt` is epoch seconds. Plan: `planType` capitalised.

**Antigravity.** `agy usage --json` through `captureCliOutput` in a fresh `mkdtemp` folder removed in `finally`, with `timeoutMs` 25 000 (the helper's default of 5 s is for version checks), env `AGY_CLI_DISABLE_AUTO_UPDATE: "true"`. Success needs exit code 0, `status: "SUCCESS"` and `command.name: "usage"`; anything else that isn't recognised below is `failed`. From `command.data.groups`, the bucket with id exactly `gemini-weekly` that is not `disabled`; `windowMinutes` 10080. Missing or empty `groups` → `failed`; a report with other valid buckets but not this one → ok with `weekly: null`. If that bucket's `window` is not `"weekly"`, or its `remaining_fraction` is not a finite number from 0 to 1 (missing included), → `failed`, so the last good reading stays. `usedPercent = (1 - remaining_fraction) * 100` rounded to tenths; a `reset_time` at the epoch means null. Taskflow has no Antigravity sign-in setting, and `agy` gives no known sign of an API-key setup, so that shows as `failed` (accepted). stderr or stdout matching `/please (sign|log) in|not (signed|logged) in/i` → `signed-out`; `/unexpected argument "usage"/` → `update-required`, "Update Antigravity to 1.5.22 or newer".

- [ ] **Step 1: Write the failing tests** with these recorded fixtures:
  - Claude `{ subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: null, seven_day: { utilization: 32, resets_at: "2026-12-27T07:00:00+00:00" } } }` → ok, "Max", 32.
  - Claude: API key account → not-applicable; `tokenSource: "none"`, `apiKeySource: "none"` → signed-out; subscription account with `rate_limits_available: false` → failed; subscription account with no `apiProvider` → ok; `usage` rejecting → failed; `seven_day: null` → ok with `weekly: null`; the abort signal has fired after every outcome.
  - Codex `{ rateLimits: { limitId: "codex", planType: "pro", primary: { usedPercent: 37, windowDurationMins: 10080, resetsAt: 1798342390 }, secondary: null } }` → ok, "Pro", 37.
  - Codex: 5-hour primary plus weekly secondary → the secondary; a secondary without a length → weekly, 10080; an answer with `rateLimitsByLimitId.codex` → that one; monthly only → ok with `weekly: null`; signed out; API key.
  - Antigravity: `gemini-weekly` 0.6059467196464539 beside a `3p-weekly` 0.5 → 39.4, reset "2026-12-27T05:04:15Z"; exit 1 with "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." → signed-out (recorded 2026-12-22); unknown argument; disabled bucket; no groups; fraction 60; no fraction; `window: "5h"` on `gemini-weekly`; status "ERROR"; invalid JSON; the temporary folder is gone afterwards.
  - Every reader: aborting mid-read settles it, stops the child and runs its cleanup. For Claude and Codex, use a real child that ignores SIGTERM and closed stdin and never answers the usage request: it is gone, and the reader has settled, within 1.5 s.
- [ ] **Step 2:** The tests fail. **Step 3:** Implement. **Step 4:** They pass.
- [ ] **Step 5: Live check on this Mac.** Run the Claude reader once normally. Then run the Claude and Codex readers with `CLAUDE_CONFIG_DIR` / `CODEX_HOME` set to a new empty folder; both must return `signed-out`. If Claude's init account looks different, fix the rule and add that shape as a fixture.
- [ ] **Step 6:** Commit `feat(limits): read weekly limits from Claude, Codex and Antigravity`.

## Task 1.4: The service

**Files:**
- Create: `packages/backend/src/services/usage-limits/service.ts`, `packages/backend/tests/services/usage-limits-service.test.ts`

**Produces:**

```ts
interface UsageLimitsService {
    get(): Promise<UsageLimitsResponse>;
    /** Refuses new reads, aborts running ones, and waits up to 2 s for their cleanup (a reader needs at most 1 s). */
    dispose(): Promise<void>;
}
function createUsageLimitsService(deps: {
    getSettings: () => Promise<AppSettings>;
    readers: Record<UsageLimitAgentType, UsageReader>;
    isInstalled: (agent: UsageLimitAgentType) => boolean; // Bun.which on buildShellPath(), per call
    now?: () => number;
    timeoutMs?: number; // 25_000
}): UsageLimitsService;
```

Accounts per call: default account, then `settings[type].accounts` in order, then Antigravity. For Claude and Codex, env from `headlessAgentEnv(type, { type, account: id }, settings, null)`, passing `DEFAULT_AGENT_ACCOUNT_ID` explicitly for the default row: leaving it out would use the configured default account. Antigravity uses `headlessAgentEnv("antigravity", undefined, settings, null)`. Look up CLIs through `AGENT_CLI_COMMANDS` in `runtime-detector.ts`, exporting it (Antigravity's is `agy`).

State is keyed by agent plus canonical home folder: `realpath` of `resolveAgentAccount(...).effectiveHomeDir`, or the resolved path if the folder doesn't exist. Duplicates keep the first row, and in-flight reads and waits use the same key.

The 2 minutes count from the start of the last attempt, separately from `readAt`. Claude's longer wait counts from the failure. Only the current attempt may publish a result: one that settles after its timeout is ignored.

Keep every started reader's promise in a separate set until it settles, timed-out ones included; `dispose()` waits on that set, not on the in-flight map. Check the disposed flag right before starting each reader, after the awaits for settings and `realpath`, with no await in between.

- [ ] **Step 1: Write the failing tests** (fake clock and readers):
  - Order and labels: "Claude", then "Work" for a configured account, "Codex", "Antigravity"; not-installed agents and `not-applicable` accounts have no row.
  - A configured account with the default folder, or a symlink to it, adds no second row and no second read.
  - With `defaultAccount` set to "Work", the default row still reads the native folder.
  - Second `get()` at +119 s reads nothing and returns the first `readAt`; at +120 s it reads again.
  - Two `get()` calls at once make one read per account and return equal rows.
  - Codex failing after a good reading: keeps `weekly` and `readAt`, sets `error` with `retryAt` null; read again at +120 s.
  - Claude failing every time at once: reads happen at 0, 10, 40, 100 and 160 minutes and not one second earlier; `retryAt` matches; a success goes back to 2 minutes and clears `error`.
  - Claude signed out: `weekly` null (an earlier reading is dropped), `error.kind` "signed-out", retried at +120 s.
  - A reader that never settles: `get()` resolves at the timeout with the other rows intact, that reader's signal aborted, and "Couldn't read limits" on its row. When it then resolves with a good reading, nothing changes.
  - An account whose `homeDir` changes shows no old reading; a deleted account has no row.
  - `dispose()` during a read aborts its signal and resolves once the reader settles, or after 2 s if it doesn't; a later `get()` starts no reader. `dispose()` right after a timeout still waits for that reader's cleanup. `dispose()` while `getSettings` is pending: when it resolves, no reader starts and `get()` settles.
  - Privacy: a configured account's `homeDir` appears in no response field, and `label` is exactly the name typed in Settings, `@` included (clients already get that name with the settings). Reader results have no field for an email or token.
- [ ] **Step 2:** Fail. **Step 3:** Implement. **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(limits): throttled usage limits service`.

## Task 1.5: The request

**Files:**
- Create: `packages/backend/src/handlers/usage-limits.ts` (`registerUsageLimitsHandlers({ router, usageLimitsService })`)
- Modify: `packages/backend/src/index.ts` (beside `registerDevServerHandlers`), `packages/backend/src/services/data-dir-gate.ts` (`UNGATED_MESSAGES`: a read can take 25 s, a data-folder change waits only 15 s for running requests, and this one touches only base settings and the agents' own folders), `packages/backend/src/ws/mobile-policy.ts` (`MOBILE_ALLOWED_READ_WS_TYPES`), `packages/backend/src/ws/mobile-policy.test.ts`

- [ ] **Step 1:** Add a policy test: `guard(MSG.USAGE_LIMITS_GET, {}, ctx)` resolves for the mobile principal. Add a gate test beside the existing ones: `isUngatedMessage(MSG.USAGE_LIMITS_GET)` is true. Both fail.
- [ ] **Step 2:** Add the type to both lists, the handler, and the wiring. In `shutdown` in `index.ts`, start `usageLimitsService.dispose()` at the top beside `tailscaleShutdown` and await it in the existing `Promise.allSettled`: Electron allows 5 s for the whole quit, so it must run in parallel. Three other exits skip `shutdown` while the server already answers requests: the first `requestRestart` and `requestShutdown` callbacks, and the `catch` at the end of `main()`. Await `dispose()` there before exiting too (the service may not exist yet, so call it through an optional reference). The tests pass.
- [ ] **Step 3:** `bun run typecheck`, `bun run lint`, `bun test packages/backend packages/shared` pass.
- [ ] **Step 4:** Start a sandboxed dev backend (see handoff), send `usage-limits:get` once over its WebSocket, and compare the three rows with UsageTray. Then restart the backend, send the request and SIGTERM the backend while the reads run: it exits within 5 s and none of the CLI processes it started are left. Don't repeat this; it costs a Claude read.
- [ ] **Step 5:** Commit `feat(limits): usage-limits:get request`, and update the handoff.
