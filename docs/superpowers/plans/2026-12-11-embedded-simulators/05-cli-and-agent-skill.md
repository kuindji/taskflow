# Section 5: CLI (`taskflow-cli.sh` + `taskflow-cli-bin.ts`), command doc, and agent prompt

**Goal:** Expose a unified `taskflow-cli sim` interface in both shell and compiled TypeScript CLIs, document it, and nudge agents in the Taskflow system prompt.

## Unified CLI contract (must hold identically in both `taskflow-cli.sh` and `taskflow-cli-bin.ts`)

Subcommands:
- `taskflow-cli sim devices [--ios|--android]`
  - Calls `GET /api/sim/devices` (with `?platform=ios` or `?platform=android`).
  - Rejects passing both `--ios` and `--android` or unknown flags (prints usage to stderr, exits 1).
- `taskflow-cli sim open --ios <udid-or-name> [--label "<text>"] [--project|--master]`
- `taskflow-cli sim open --android <avd-name> [--label "<text>"] [--project|--master]`
  - Requires exactly one of `--ios <val>` or `--android <val>` with a non-empty value; rejects unknown flags or missing option values (prints usage to stderr, exits 1).
  - Calls `POST /api/sim/tabs` with standard auth and context headers (`x-taskflow-task-id`, `x-taskflow-project-id`), body `{ platform, device, label?, scope? }`, and a 120s request timeout.
  - On 2xx: prints JSON response body (`{"tab":{...}}`) to stdout and exits 0.
- `taskflow-cli sim list [--project|--master]`
  - Calls `GET /api/sim/tabs` (with optional `?scope=project|master`).
- `taskflow-cli sim close <tabId>`
  - Requires `<tabId>` (otherwise prints usage to stderr, exits 1).
  - Calls `DELETE /api/sim/tabs/<tabId>` with a 30s request timeout.
- **Error stream parity for `sim` commands:**
  - On any non-2xx HTTP status (400, 404, 409, 503) or transport failure, BOTH `taskflow-cli.sh` and `taskflow-cli-bin.ts` print the error body/message to **stderr** (nothing to stdout) and exit 1. (Avoid the legacy `browser` shell behavior that writes API error bodies to stdout!)
  - Keep context and auth headers in the existing request helpers (extending the shell helper with an optional `--max-time` parameter and stderr-on-error mode for `sim` routes so `sim open` does not inherit curl's default or short timeout).

## Tasks

### 5.1 Implement `sim` subcommands in `taskflow-cli.sh` and `taskflow-cli-bin.ts`

- Update `packages/backend/src/services/taskflow-cli.sh`.
- Update `packages/backend/src/services/taskflow-cli-bin.ts`.
- Add `sim` to top-level help text in both files.

### 5.2 Add command doc and update agent skill prompt

- Create `packages/backend/src/services/taskflow-cli-sim-commands.md`:
  - Documents `sim devices`, `sim open --ios`, `sim open --android`, `sim list`, `sim close`.
  - Shows example JSON output with `tab.id` and `tab.deviceId` (iOS UDID or Android `emulator-<port>`).
  - Explains that standard tools (`xcrun simctl`, `xcodebuild`, `adb -s <deviceId>`) target `deviceId` directly, and that closing the tab (in Taskflow or via `sim close`) shuts down the simulator.
- Reference `@taskflow-cli-sim-commands.md` in `packages/backend/src/services/taskflow-cli-skill.md`.
- Register `"taskflow-cli-sim-commands.md"` in `COMMAND_FILES` in `packages/backend/src/services/internal-agent-skill.ts`.
- Add a concise paragraph in `PROMPT_BASE` in `packages/backend/src/services/internal-agent-skill.ts` right after the browser paragraph instructing agents to open simulators inside Taskflow with `taskflow-cli sim open --ios "<device>"` or `taskflow-cli sim open --android "<avd>"` and close them with `taskflow-cli sim close <tabId>` when done.

## Tests

- Define a shared contract test suite covering both `taskflow-cli.sh` (`packages/backend/tests/services/taskflow-cli.test.ts`) and `taskflow-cli-bin.ts` (`packages/backend/tests/services/taskflow-cli-bin-session.test.ts`):
  - `sim devices`, `sim devices --ios`, `sim devices --android`, conflicting `--ios --android` rejection.
  - `sim open --ios`, `sim open --android`, `--label`, `--project`, `--master`, missing device value, unknown flag rejection.
  - `sim list`, `sim list --project`, `sim list --master`.
  - `sim close <tabId>`, missing `<tabId>` rejection.
  - Error status propagation (409 conflict, 404 not found, 503 unavailable) verified on **stderr** with empty **stdout** and exit code 1 in BOTH implementations.
- Update `packages/backend/tests/services/internal-agent-skill.test.ts` to verify `taskflow-cli-sim-commands.md` is emitted and the `PROMPT_BASE` instruction is present.

## Verification

- `bun test packages/backend/tests/services/taskflow-cli.test.ts packages/backend/tests/services/taskflow-cli-bin-session.test.ts packages/backend/tests/services/internal-agent-skill.test.ts` passes.
- `bun run --filter @taskflow/backend typecheck` passes.
