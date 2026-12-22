# Section 1: Checking

## Task 1.1: Shared types

**Files:**
- Create: `packages/shared/src/types/provider-update.ts` (exported from the types index)
- Modify: `packages/shared/src/constants.ts`, `packages/shared/src/utils/version.ts`, and the existing version tests

**Produces:**

```ts
type ProviderUpdateRun =
    | { state: "waiting" }
    | { state: "updating" }
    | { state: "updated"; version: string }
    | { state: "failed"; message: string };

interface ProviderStatus {
    type: AgentType;
    installed: string; // "2.6.5"
    latest: string | null; // null: unknown
    availability: "current" | "available" | "blocked" | "unknown";
    blockedReason?: string; // set when blocked
    liveSessions: number;
    run?: ProviderUpdateRun; // absent: idle
}

interface ProviderUpdatesResponse { providers: ProviderStatus[] }
interface ProviderUpdatesListPayload { recheck?: boolean }
interface ProviderUpdatePayload { type: AgentType; confirmedSessions: number }
type ProviderUpdateResult =
    | { ok: true } // accepted, not finished
    | { ok: false; reason: "sessions-changed"; liveSessions: number }
    | { ok: false; reason: "not-available" };

function compareVersions(a: string, b: string): number | null; // null: one does not parse
```

`MSG.PROVIDER_UPDATES_LIST: "provider-updates:list"` (request and broadcast, like `DEV_SERVER_LIST`) and `MSG.PROVIDER_UPDATE: "provider-updates:update"`.

- [ ] **Step 1: Failing tests** for `compareVersions`: `2.6.10 > 2.6.9`; `"opencode v2.0.29" < "2.6.6"`; `"2.1.355 (Claude Code)"` equals `2.1.355`; `"unknown"` gives `null`.
- [ ] **Step 2:** Implement on top of `parseVersion`; tests pass; typecheck; commit `feat(shared): provider update types`.

## Task 1.2: Latest versions and how to update

**Files:**
- Create: `packages/backend/src/services/provider-updates/provider-definitions.ts`, `packages/backend/src/services/provider-updates/__tests__/provider-definitions.test.ts`
- Modify: `packages/backend/src/services/runtime-detector.ts` (export `getRuntimeVersion` for the Node probe)

**Produces:**

```ts
interface ProviderCommand { argv: string[]; env?: Record<string, string> }
interface ProviderPlan {
    lookupLatest(): Promise<{ version: string; nodeRange?: string } | null>;
    /** A string is the reason there is no command. */
    command: ProviderCommand | string;
    /** Set when the CLI is a script Node runs; its engines range then applies. */
    runsOnNode: boolean;
}
function resolveProviderPlan(agent: AgentAvailability, deps?: ProviderPlanDeps): Promise<ProviderPlan>;
```

`ProviderPlanDeps` injects `fetch`, `realpath`, `readFile`, `homeDir`, `platform`, `arch`, `env`.

Rules, by agent. `<path>` is `agent.path`, never a bare name:

| Agent | Command | Latest |
|---|---|---|
| claude | `<path> update` | native: text at `https://downloads.claude.ai/claude-code-releases/<channel>`; else npm `@anthropic-ai/claude-code` |
| codex | `<path> update` | npm `@openai/codex` |
| opencode | `<path> upgrade` | installed major 2 or more: npm `@opencode/cli`; else `opencode-ai` |
| pi | `<path> update --self` | npm `@earendil-works/pi-coding-agent` |
| kimi, native | `bash -c "set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash"`, env `KIMI_INSTALL_DIR=<folder above bin>`, `KIMI_NO_MODIFY_PATH=1` | text at `https://code.kimi.com/kimi-code/latest` |
| kimi, other | reason `Update it in a terminal with kimi upgrade` | npm `@moonshot-ai/kimi-code` |
| antigravity | `<path> update`, env without `AGY_CLI_DISABLE_AUTO_UPDATE` | `version` in `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<target>.json` |

- npm lookups read `version` and `engines.node` from `https://registry.npmjs.org/<package>/latest`.
- Claude is native when the real path contains `/.local/share/claude/` or `/claude/versions/`, or on Windows ends in `/.local/bin/claude.exe`. `<channel>` is `autoUpdatesChannel` (`latest` or `stable`) from `settings.json` in the Claude config folder, else `latest`. Skip t3code's managed-settings lookup.
- Kimi is native on macOS and Linux when the real path is `<dir>/bin/kimi` and not under `node_modules`, Homebrew's `Cellar`, or `/nix/store`.
- `<target>`: port `antigravityCliTarget` from t3code's `antigravityCliRelease.ts`.
- `runsOnNode` is true when the real path ends in `.js`, `.mjs` or `.cjs`, or the file starts with `#!` and names `node`.
- A version that is not `N.N.N` with an optional suffix, a non-2xx answer, a timeout or a network error gives `null`.

- [ ] **Step 1: Failing tests:** one per table row, checking argv, env and URL; Claude `stable` channel; OpenCode 1.x picks `opencode-ai`; Kimi under `node_modules` returns the reason; a 500, a timeout and an HTML body each give `null`.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): provider lookups and update commands`.

## Task 1.3: Status

**Files:**
- Create: `packages/backend/src/services/provider-updates/provider-checker.ts`, `__tests__/provider-checker.test.ts` beside the other

**Consumes:** `resolveProviderPlan`, `compareVersions`.

**Produces:**

```ts
type ProviderCheck = Omit<ProviderStatus, "liveSessions" | "run"> & { command: ProviderCommand | null };
interface ProviderChecker {
    /** Detects again, updates the shared `agents` array in place, then looks up versions. Concurrent calls share one run. */
    check(): Promise<void>;
    /** Detects one agent again without a lookup; returns its version, "" when unreadable. */
    redetect(type: AgentType): Promise<string>;
    list(): ProviderCheck[]; // available agents only
    lastCheckedAt(): number | null;
}
function createProviderChecker(deps: {
    agents: AgentAvailability[]; // the array index.ts already shares
    detectAgents: () => Promise<AgentAvailability[]>;
    resolvePlan: typeof resolveProviderPlan;
    nodeVersion: () => Promise<string | null>; // the `node` on buildShellPath()
    onAgentsChanged: () => void;
    now?: () => number;
}): ProviderChecker;
```

- Availability: `unknown` when either version does not parse; `current` when installed >= latest; otherwise `blocked` with a reason, or `available`.
- Blocked when the plan has no command (use its reason), or when `runsOnNode`, `nodeRange` is set and `Bun.semver.satisfies(node, range)` is false: `Needs Node 22.19.0 or newer (this machine uses 22.14.0)`. For a range that is not a plain `>=X`, say `Needs Node <range> (this machine uses …)`. Unknown Node version: not blocked.
- A `null` lookup keeps the previous `latest` and recomputes availability from it.
- A detection that times out (`version: ""`) keeps the known version. `available: false` removes the row.
- `onAgentsChanged` fires only when an entry really changed. Entries are mutated, never replaced, because `routes.ts`, `remote-agent-service.ts` and `index.ts` hold the same objects.

- [ ] **Step 1: Failing tests:** each availability; Pi's exact blocked text; the same range on a native binary stays available; a failed lookup after a good one keeps `available`; two parallel `check()` calls do one lookup each; an upgraded CLI mutates the shared entry and fires `onAgentsChanged` once.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): check agent CLIs for updates`. Update the handoff.
