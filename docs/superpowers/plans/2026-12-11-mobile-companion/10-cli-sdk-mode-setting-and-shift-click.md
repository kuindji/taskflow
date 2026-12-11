# Section 10 (Stage 2): Default CLI/SDK mode setting, Shift+Click option, and final verify

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §1 & §6.

**Goal:** Give desktop users full dual-mode control per TSK-11: a global default session mode setting (`CLI` vs `SDK`) in Settings -> Defaults, a per-launch Session Mode selector in the Shift+Click `AgentOptionsDialog` / `AgentOptionsPanel`, end-to-end propagation to `MSG.SESSION_CREATE` (with zero terminal flicker on optimistic tab creation), and final monorepo verification.

## Task 1: `defaultSessionMode` setting in shared, `SettingsStore`, and Settings -> Defaults

- [ ] `packages/shared/src/types/settings.ts`:
  - Add `defaultSessionMode: SessionMode` to `GeneralSettings` (default `"cli"`).
- [ ] `packages/backend/src/services/settings-store.ts`:
  - Wire `general.defaultSessionMode` in ALL three explicit paths (`DEFAULTS`, disk load/normalization rejecting invalid values back to `"cli"`, and section update normalization).
- [ ] `packages/backend/src/services/session-lifecycle.ts`:
  - Confirm default resolution when `opts.mode` is omitted on a new interactive desktop WS launch:
    - For `shell`, `editor`, `flow`, `remoteControl`, `internal`, or agents where `!supportsSdkMode(type)` (`pi`): always resolve to `"cli"` (and reject explicit `mode: "sdk"`).
    - For all other new interactive desktop launches: resolve to `settings.general.defaultSessionMode`.
    - For `resumeSession`: ALWAYS preserve `resumeSession.mode ?? "cli"` and saved verbatim `agentOptions`.
    - For TUI (`controller.ts`, `action-runner.ts`, `app.ts`) and HTTP `POST /api/sessions`: remain pinned to `mode: "cli"`.
- [ ] `packages/ui/src/components/settings/sections/DefaultsSection.tsx` & `SettingsModal.tsx`:
  - Add **"Default Session Mode"** `<Select>` directly below **"Default Agent"**:
    - `"cli"` -> `"CLI (Terminal)"`
    - `"sdk"` -> `"SDK (Chat)"`
    - Hint: `"How new agent sessions launch by default. Agents without SDK support (such as Pi) always use CLI. Hold Shift when clicking an agent to override."`
  - Update typed `AppSettings` fixtures in BOTH `packages/ui` (`packages/ui/src/lib/test-settings.ts`, `packages/ui/src/components/sidebar/NewTaskDialog.start-with.test.tsx:55`, and any remaining matches from `rg "AppSettings" packages/`) AND `packages/tui` (`packages/tui/src/settings/store.test.ts:6`, `packages/tui/src/opentui/test-helpers.ts:78`) to include `defaultSessionMode: "cli"`.

## Task 2: Shift+Click dialog (`AgentOptionsPanel` / `AgentOptionsDialog`) mode option

- [ ] Keep saved `AgentLaunchOptions` pure CLI flag configs so flows, actions, and schedules cannot accidentally run in SDK mode. Pass the optional launch override separately as `onRun(options, mode)`.
- [ ] `packages/ui/src/components/workspace/AgentOptionsPanel.tsx`:
  - Add optional `showSessionMode?: boolean` (set `true` in `AgentOptionsDialog.tsx`, `false` in `ActionEditor` / `InlineActionEditor` / `BuiltinActionEditor` / `ScheduleForm` / `NewTaskDialog` / `headless` mode).
  - When `showSessionMode && !headless && supportsSdkMode(agentType)`, render a **"Session Mode"** `<Select>` at the top of the panel:
    - `"default"` -> `Default (${settings.general.defaultSessionMode === "sdk" ? "SDK" : "CLI"})`
    - `"cli"` -> `"CLI (Terminal)"`
    - `"sdk"` -> `"SDK (Chat)"`
  - Pass resolved override (`undefined` when `"default"`, else `"cli" | "sdk"`) to `onRun(options, mode)`.
- [ ] `packages/ui/src/components/workspace/AgentOptionsDialog.tsx`, `AgentDropdownMenu.tsx`, `Workspace.tsx`, and `packages/ui/src/stores/session-store.ts`:
  - Propagate `mode?: SessionMode` from `AgentOptionsDialog` -> `AgentDropdownMenu` (`onNewTab(agentType, undefined, options, mode)`) -> `Workspace.handleNewTab` -> `sessionStore.createSession({ ..., mode })` -> `MSG.SESSION_CREATE`.
  - Plain click (without Shift) omits `mode` so the target backend's `settings.general.defaultSessionMode` applies automatically, and `sessionStore.createSession` sets the optimistic tab's `sessionMode` from `SessionCreateResponse.mode` so SDK-default launches render `<SdkSessionPane>` immediately without flashing `<TerminalPane>`.

## Task 3: Unit tests & full monorepo verification

- [ ] Write `packages/backend/src/services/__tests__/session-mode-resolution.test.ts`:
  - `defaultSessionMode: "sdk"` launches `claude`/`codex`/`opencode`/`kimi`/`antigravity` in SDK mode when `mode` omitted, falls back to `"cli"` for `pi`, `shell`, `editor`, `flow`, `remoteControl`, `internal`, TUI, and HTTP `POST /api/sessions`.
  - Explicit `mode: "cli"` overrides `defaultSessionMode: "sdk"`; explicit `mode: "sdk"` overrides `defaultSessionMode: "cli"`; explicit `mode: "sdk"` on `pi` or `shell` throws.
  - `resumeSession` preserves `ref.mode ?? "cli"` and verbatim saved `agentOptions` even when `defaultSessionMode` and agent defaults have changed.
- [ ] Write `packages/ui/src/components/workspace/AgentOptionsDialog.mode.test.tsx` (happy-dom, run solo):
  - Shows Session Mode selector for `claude` and `codex`, hides it for `pi` and when `headless` is true.
  - Submitting with `"Default"` omits `mode`; selecting `"SDK"` or `"CLI"` forwards the exact override to `onRun`.
- [ ] Write `packages/ui/src/components/settings/sections/DefaultsSection.mode.test.tsx` (happy-dom, run solo).
- [ ] Full monorepo verification:
  - Run all backend, shared, tui, session-ui, and mobile tests, plus touched UI tests one file at a time.
  - Run `bun run typecheck`, `bun run lint`, `bun run build`, and `bun run build:backend:bin`.
  - Run final full-range review with Codex `gpt-6.2-sol` (Mode A against Section 1's base commit), triage into `reviews/final-triage.md`, and fix any confirmed findings.

## Verification & commit

```bash
bun test packages/backend/src/services/__tests__/session-mode-resolution.test.ts
bun test packages/ui/src/components/workspace/AgentOptionsDialog.mode.test.tsx
bun test packages/ui/src/components/settings/sections/DefaultsSection.mode.test.tsx
bun run typecheck
bun run lint
bun run build
bun run build:backend:bin
bun fmt <changed files>
```

Commit message: `feat(ui,backend): add default CLI/SDK session mode setting and Shift+Click override`
