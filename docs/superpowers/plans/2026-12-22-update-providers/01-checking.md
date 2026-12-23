# Section 1: Checking

## Task 1.1: Shared types

**Files:**
- Create: `packages/shared/src/types/provider-update.ts` (exported from the types index)
- Modify: `packages/shared/src/constants.ts`

**Produces:**

```ts
type ProviderUpdateRun =
    | { state: "waiting" }
    | { state: "updating" }
    | { state: "confirm" } // more sessions started while it waited; needs a new confirmation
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
```

`MSG.PROVIDER_UPDATES_LIST: "provider-updates:list"` (request and broadcast, like `DEV_SERVER_LIST`) and `MSG.PROVIDER_UPDATE: "provider-updates:update"`.

- [ ] **Step 1:** Add them; typecheck; commit `feat(shared): provider update types`.

## Task 1.2: Latest versions and how to update

**Files:**
- Create: `packages/backend/src/services/provider-updates/provider-definitions.ts`, `packages/backend/src/services/provider-updates/__tests__/provider-definitions.test.ts`
- Modify: `packages/backend/src/services/runtime-detector.ts` (export `getRuntimeVersion` for the Node probe)

**Produces:**

```ts
interface ProviderCommand { argv: string[]; env?: Record<string, string>; unsetEnv?: string[] }
interface ProviderPlan {
    lookupLatest(): Promise<{ version: string; nodeRange?: string } | null>;
    /** A string is the reason there is no command. */
    command: ProviderCommand | string;
    /** Package or URL the version came from; a cached answer is only reused for the same source. */
    latestSource: string;
    /** The Node that runs this CLI when it is a Node script; its engines range then applies. */
    nodePath: string | null;
}
/** The full version, prerelease included, inside `--version` output; null when there is none. */
function readVersion(output: string): string | null;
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
| antigravity | `<path> update`, `unsetEnv: ["AGY_CLI_DISABLE_AUTO_UPDATE"]` | `version` in `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<target>.json` |

- npm lookups read `version` and `engines.node` from `https://registry.npmjs.org/<package>/latest`.
- Claude is native when the real path, with backslashes turned into slashes, contains `/.local/share/claude/` or `/claude/versions/`, or on Windows ends in `/.local/bin/claude.exe`. `<channel>` is `autoUpdatesChannel` (`latest` or `stable`) from `settings.json` in the Claude config folder, else `latest`. Skip t3code's managed-settings lookup.
- Kimi is native only when the real path is exactly `<home>/.kimi-code/bin/kimi`, the vendor's default. A custom folder looks like any other `bin/kimi`, so it gets the manual reason.
- `<target>`: port `antigravityCliTarget` from t3code's `antigravityCliRelease.ts`.
- `nodePath`: from the real file's `#!` line. `env node` means `node` on the shared `PATH`; an absolute path means that file; anything else, native binaries included, means null.
- On Windows every command is the reason `Update it in a terminal with <command>`.
- A version that is not `N.N.N` with an optional suffix, a non-2xx answer, a timeout or a network error gives `null`.

- [ ] **Step 1: Failing tests:** one per table row, checking argv, env and URL; Claude `stable` channel; OpenCode 1.x picks `opencode-ai`; Kimi under `node_modules` and at `/usr/bin/kimi` returns the reason; both shebang forms and a native binary; Windows; `readVersion` on `opencode v2.0.29`, `2.1.355 (Claude Code)`, `2.6.6-rc.1` and `unknown`; a 500, a timeout and an HTML body each give `null`.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): provider lookups and update commands`.

## Task 1.3: Status

**Files:**
- Create: `packages/backend/src/services/provider-updates/provider-checker.ts`, `__tests__/provider-checker.test.ts` beside the other
- Modify: `packages/backend/src/services/runtime-detector.ts` (split the one-agent part of `detectAgents` into an exported `detectAgent(type)`), `packages/backend/src/api/routes/session-routes.ts`, `packages/backend/src/api/routes/flow-routes.ts`

**Consumes:** `resolveProviderPlan`, `readVersion`. Compare with `Bun.semver.order`.

**Produces:**

```ts
type ProviderCheck = Omit<ProviderStatus, "liveSessions" | "run"> & { command: ProviderCommand | null };
interface ProviderChecker {
    /** Detects again, updates the shared `agents` array in place, then looks up versions. Concurrent calls share one run. */
    check(): Promise<void>;
    /** Detects one agent again and resolves its plan. `version` is this probe's own answer, null when unreadable; `row` is recomputed, null when the CLI is gone. */
    refresh(type: AgentType): Promise<{ version: string | null; row: ProviderCheck | null }>;
    list(): ProviderCheck[]; // available agents only
    lastCheckedAt(): number | null;
}
function createProviderChecker(deps: {
    agents: AgentAvailability[]; // the array index.ts already shares
    detectAgent: (type: AgentType) => Promise<AgentAvailability>;
    resolvePlan: typeof resolveProviderPlan;
    nodeVersion: (nodePath: string) => Promise<string | null>;
    /** That agent's files are being replaced right now. */
    isUpdating: (type: AgentType) => boolean;
    onAgentsChanged: () => void;
    /** After every finished check or refresh: the versions its own probes read. Skipped and unreadable agents are absent. */
    onChecked: (versions: Partial<Record<AgentType, string>>) => void;
    now?: () => number;
}): ProviderChecker;
```

- Availability: `unknown` when either version does not parse; `current` when installed >= latest; otherwise `blocked` with a reason, or `available`.
- Blocked when the plan has no command (use its reason), or when `nodePath` and `nodeRange` are set and `Bun.semver.satisfies(node, range)` is false: `Needs Node 22.19.0 or newer (this machine uses 22.14.0). Restart Taskflow after updating Node.` For a range that is not a plain `>=X`, say `Needs Node <range> (this machine uses …)`. Unknown Node version: not blocked.
- A `null` lookup keeps the previous `{ version, nodeRange }` when `latestSource` is unchanged, and recomputes availability from it. A changed source drops it.
- `refresh` reuses the cached answer when `latestSource` is unchanged and looks up otherwise.
- `check` asks `isUpdating` for each agent just before probing it and again before storing the result; when either is true, the entry and row stay as they are. `refresh` ignores it: it is called on purpose.
- `check` and `refresh` run one after another, never at the same time, so a slow `check` cannot put back the version from before an update.
- A detection that times out (`version: ""`) keeps the known version in the entry and the row. `available: false` removes the row.
- `onAgentsChanged` fires only when an entry really changed. Entries are mutated, never replaced, because `routes.ts`, `remote-agent-service.ts` and `index.ts` hold the same objects. `api/routes/session-routes.ts:64` and `api/routes/flow-routes.ts:67` copy the available types once at startup: make both read `agents` when a request comes in.

- [ ] **Step 1: Failing tests:** each availability; Pi's exact blocked text; the same range on a native binary stays available; a failed lookup after a good one keeps `available`, and keeps Pi `blocked`; `2.6.6-rc.1` is behind `2.6.6`; an agent that appears after startup can be launched through the REST route; two parallel `check()` calls do one lookup per agent; a `refresh` called during a slow `check` ends with the newer version; `refresh` of an OpenCode that went from 1.x to 2.x looks up `@opencode/cli`; `check` leaves an agent alone when `isUpdating` is true before its probe or turns true during it; `onChecked` leaves out skipped and unreadable agents and fires when nothing changed; an upgraded CLI mutates the shared entry and fires `onAgentsChanged` once.
- [ ] **Step 2:** Implement; tests pass; commit `feat(updates): check agent CLIs for updates`. Update the handoff.
