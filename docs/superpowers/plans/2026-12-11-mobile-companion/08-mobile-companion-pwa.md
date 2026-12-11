# Section 8: Mobile UI previews (owner gate), Mobile Companion PWA (`packages/mobile`), and Electron packaging

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §4–§5.

**Goal:** First present interactive iPhone-viewport HTML UI previews to the owner for visual approval (Task 0 owner gate), then build the approved Mobile Companion PWA in `packages/mobile` served by Taskflow over Tailscale HTTPS at `/mobile/` (including `/mobile/THIRD_PARTY_LICENSES.txt`), wire build/packaging across every real root and Electron packaging/dist/portable/publish entry point, verify real packaged Electron spawn and cross-platform quit behavior, and stop at the Stage 1 owner gate for live iPhone testing.

## Task 0: Mobile UI HTML previews (owner visual approval gate — runs in its own session before Task 1)

- [ ] Read the `frontend-design` skill before designing the previews.
- [ ] Create standalone interactive HTML/CSS previews under `docs/superpowers/plans/2026-12-11-mobile-companion/previews/` (`index.html` switching or laying out `390x844` iPhone device frames) showing every primary Mobile Companion view with realistic mock data:
  1. **Pair screen** (auto-pair progress + manual code entry + expired-code error state).
  2. **Home screen** (projects & pinned/active tasks, live status dots, pending-approval badges, search bar, connection pill, and openable **New Task** bottom sheet with worktree toggle + failed-worktree banner state).
  3. **Workspace Chat screen** (header with branch chip + Changes button + session switcher pills, streaming assistant markdown, collapsed and expanded `WorkLog` thinking/tool group, `command_execution` + `file_change` cards, inline **Pending Approval** card, **Pending User Input** question card, **Proposed Plan** card, and sticky safe-area **Composer** with model/effort bar + Interrupt/Force Stop).
  4. **New Session bottom sheet** (agent selector for Claude/Codex/OpenCode/Kimi/Antigravity, model/effort/permission/account selectors).
  5. **Mobile Git sheet** (staged/unstaged/untracked file list with toggles, color-coded unified file diff view, Commit Staged + Push controls).
- [ ] Serve the previews over loopback (never `file://`, which Taskflow's browser refuses):
  - Start `python3 -m http.server <port> --bind 127.0.0.1 --directory docs/superpowers/plans/2026-12-11-mobile-companion/previews` in the background.
  - Register it via `taskflow-cli devserver add --pid <pid> --label "Mobile UI previews :<port>"`.
  - Open it via `taskflow-cli browser open "http://127.0.0.1:<port>/index.html" --label "TSK-11 Mobile UI Previews"`.
- [ ] **Owner gate:** keep the preview server running, record its PID, URL, and stop command in `handoff.md`, notify the owner (`taskflow-cli notify "TSK-11: Mobile UI previews ready for review"`), and **stop** — do NOT start Task 1 until the owner approves or revises the previews. Once approved, record any visual picks in `handoff.md`, stop the preview process and unregister it with `taskflow-cli devserver remove --pid <recorded-pid>`, and remove temporary preview HTML if no longer needed (or keep committed as reference if the owner prefers).

## Task 1: Workspace scaffold, Tailwind `@theme inline`, lint, PWA manifest, and packaging wiring

- [ ] Create `packages/mobile/` workspace (`package.json`, `tsconfig.json` covering `src/` and `vite.config.ts`, `vite.config.ts`, `index.html`, `public/manifest.webmanifest`):
  - Vite config: `base: "/mobile/"`, Tailwind v4 (`@tailwindcss/vite`), React plugin, dev server on port `5174` proxying `/api` and WS to local dev backend, build output `packages/mobile/dist`.
  - Include a small prebuild/build step copying repo root `THIRD_PARTY_LICENSES.md` into `packages/mobile/dist/THIRD_PARTY_LICENSES.txt` so the upstream `t3code` MIT notice is served directly with the PWA at `/mobile/THIRD_PARTY_LICENSES.txt` (linked from the mobile menu/about footer).
  - `packages/mobile/src/styles/global.css`:
    - `@import "tailwindcss";`, `@plugin "@tailwindcss/typography";`, `@source "../../../session-ui/src";`.
    - Explicit `@theme inline { --color-background: var(--background); ... }` mapping every semantic token used by `@taskflow/session-ui` and `packages/mobile` (mirroring `packages/ui/src/styles/global.css:64-82`) plus dark-first CSS custom property values and safe-area helpers (`env(safe-area-inset-top/bottom)`).
  - `index.html` & `manifest.webmanifest`: `viewport-fit=cover`, `apple-mobile-web-app-capable=yes`, `apple-mobile-web-app-status-bar-style=black-translucent`, `display: "standalone"`, `start_url: "/mobile/"`, Taskflow 192/512 PNG icons derived from `electron/build/icon.png`.
- [ ] `.oxlintrc.json`: extend the browser environment and React rules globs to include `packages/mobile/src/**/*.ts` and `packages/mobile/src/**/*.tsx`.
- [ ] Wire `build:mobile` into **every** real root AND Electron packaging/release entry point:
  - Root `package.json`:
    - Add `"dev:mobile": "cd packages/mobile && bun run dev"` and `"build:mobile": "cd packages/mobile && bun run build"`.
    - Include `bun run build:mobile` in `build`, `package`, `dist`, `dist:mac-all`, `dist:linux`, `dist:win`, `dist:win-arm64`, `dist:win:all`, `dist:win-arm64:portable`, `release`, and `release:mac-all`.
  - `electron/package.json`:
    - Add `{ "from": "../packages/mobile/dist", "to": "mobile" }` and `{ "from": "../THIRD_PARTY_LICENSES.md", "to": "THIRD_PARTY_LICENSES.md" }` to global `build.extraResources` (applies to macOS, Windows, and Linux alongside platform-specific backend resources).
    - Wire direct Electron packaging/dist/portable/publish scripts (`pack`, `dist`, `dist:win`, `dist:win-arm64`, `dist:win:portable`, `dist:win-arm64:portable`, `dist:linux`, `publish`, `publish:mac-all`, `publish:linux`) to ALWAYS run `bun run --cwd .. build:mobile` first (never skip rebuilding just because a stale `packages/mobile/dist/index.html` already exists).
- [ ] `electron/src/backend-manager.ts`: pass `TASKFLOW_MOBILE_DIR` in backend spawn env (`join(process.resourcesPath, "mobile")` when `app.isPackaged`, else `join(__dirname, "..", "..", "packages", "mobile", "dist")`).

## Task 2: Resilient origin-bound Mobile WebSocket & HTTP client

- [ ] `packages/mobile/src/lib/mobile-client.ts` (new):
  - Implements `SdkTransport` (`sendRequest`, `subscribeEvents`, `onReconnect`) plus `connect()`, `disconnect()`, `status: "connecting" | "connected" | "reconnecting" | "unauthorized"`.
  - Stores the mobile bearer token in origin-scoped `localStorage` (strictly isolated by `scheme + host + port` — safe even when another app shares the MagicDNS hostname on `:443`).
  - Connects same-origin WebSocket (`wss://<location.host>/` or `ws://` in local dev) passing subprotocols `["taskflow", `taskflow.mobile.${token}`]`.
  - Sends `Authorization: Bearer <token>` on `GET /api/mobile/auth/status` and `POST /api/mobile/auth/logout`.
  - Heartbeat: sends `MSG.SYSTEM_INFO` every 15 s while foregrounded; forces reconnect if no reply within 10 s.
  - Backoff & wakeups: reuses `@taskflow/shared/remote/reconnect-policy`, listening to `document.visibilitychange` and `window` `"online"` / `"offline"`.
  - **Handshake failure & revocation classification:** on close code `4401`, clear stored token and set `"unauthorized"`. On any abnormal close / failed browser handshake (where Safari may not surface `4401`), call `GET /api/mobile/auth/status` with the stored Bearer token:
    - `401` or `{ authenticated: false }` -> clear stored token and transition to `"unauthorized"` (route to Pair screen).
    - Network error / 5xx -> remain `"reconnecting"` with backoff.

## Task 3: Mobile screens, worktree-safe auto-start, and mobile Git sheet

- [ ] `packages/mobile/src/screens/PairScreen.tsx`:
  - Extracts `#code=...` from `window.location.hash`, strips it immediately via `history.replaceState`, posts `{ code, deviceName }` to `POST /api/mobile/pair/exchange`, stores returned `token` in `localStorage`, and connects.
  - Manual code input fallback and clear expired/invalid code messaging.
- [ ] `packages/mobile/src/screens/HomeScreen.tsx`:
  - Fetches `MSG.PROJECT_LIST`, `MSG.TASK_LIST`, `MSG.AGENTS_LIST`, `MSG.SETTINGS_GET`, and `MSG.SDK_PENDING_REQUESTS_LIST` on connect/reconnect; subscribes to `MSG.PROJECT_CREATED/UPDATED/REMOVED`, `MSG.TASK_CREATED/UPDATED/DELETED`, `MSG.SESSION_STATUS`, `MSG.SDK_PENDING_REQUESTS_CHANGED`.
  - Lists active tasks grouped by project (pinned tasks on top) with live status dots, active SDK session count, and pending-approval badges.
  - Search bar + **"New Task"** bottom sheet:
    - Project picker, title/description, worktree toggle (checked by default matching desktop TSK-2), optional "Start SDK session" toggle with agent selection. Never sends `initCommand` (backend derives from `project.defaultInitCommand`).
    - **Worktree-safe auto-start (explicit 4-state contract):** subscribe to `MSG.TASK_UPDATED` *before* calling `MSG.TASK_CREATE`.
      - **Disabled** (`!task.worktree.enabled`): launch `MSG.SESSION_CREATE` (`mode: "sdk"`, no `cwd`) immediately in `project.path` without waiting for `worktree.path`!
      - **Pending** (`task.worktree.enabled && !task.worktree.path && !task.worktree.setupError`): wait for `TASK_UPDATED` (with refetch reconciliation on reconnect) and launch only after `task.worktree.path` is populated.
      - **Failed** (`task.worktree.enabled && !task.worktree.path && Boolean(task.worktree.setupError)`): abort auto-start immediately, display `task.worktree.setupError`, and offer an explicit **"Use Main Checkout"** button calling `MSG.TASK_DISABLE_FAILED_WORKTREE` (`{ taskId }`) followed by an explicit user tap to start the session.
  - Top-bar connection pill, Licenses link (`/mobile/THIRD_PARTY_LICENSES.txt`), and Sign Out button (`POST /api/mobile/auth/logout` + clear `localStorage`).
- [ ] `packages/mobile/src/screens/WorkspaceScreen.tsx`:
  - Header: back to Home, task/project title + git branch chip, **"Changes"** button (`MobileGitSheet`), session switcher pills (all SDK sessions; CLI sessions shown as compact read-only status chips).
  - **"New Session"** bottom sheet: agent picker filtered to installed `SDK_SUPPORTED_AGENT_TYPES`, model picker, effort/thinking, permission mode, Claude/Codex account picker; launches `MSG.SESSION_CREATE` with `mode: "sdk"` (no `cwd`). Disabled with a clear indicator while `task.worktree.enabled && !task.worktree.path`.
  - **Failed worktree recovery banner in `WorkspaceScreen`:** whenever persisted `task.worktree.enabled && !task.worktree.path && Boolean(task.worktree.setupError)` (including when reopening an already-failed task from Home) **OR** when the root task is already Disabled while any active or archived subtask under `task.id` (checking `MSG.TASK_LIST_ARCHIVED` as well as active tasks) still has `worktree.enabled && !worktree.path && Boolean(task.worktree.setupError)`, display the recovery banner with the **"Use Main Checkout"** (or **"Finish Worktree Cleanup"**) button calling `MSG.TASK_DISABLE_FAILED_WORKTREE` (`{ taskId }`) so the user can recover even after a page refresh when only an archived subtask remains failed.
  - Interrupted SDK session banner: **"Resume Session"** (`MSG.SESSION_RESUME`) and **"Close"** (`MSG.SESSION_CLOSE`).
  - Session overflow menu: Rename (`MSG.SESSION_RENAME`), Close (`MSG.SESSION_CLOSE`).
  - Body: mounts `<SdkSessionView>` from `@taskflow/session-ui`.
- [ ] `packages/mobile/src/components/MobileGitSheet.tsx`:
  - Fetches `MSG.GIT_STATUS` for the task/project `cwd`.
  - Lists staged, modified, and untracked files using repository-relative paths with stage/unstage toggles (`MSG.GIT_STAGE` / `MSG.GIT_UNSTAGE` passing `{ repoPath, filePath }`).
  - Tapping a file calls `MSG.GIT_DIFF_FILE` (`{ repoPath, filePath }`) for the unified patch and `MSG.GIT_DIFF_FILE_CONTENT` for structured `tooLarge` / `binary` states.
  - Commit message box + **Commit Staged** calling `MSG.GIT_COMMIT` with explicit `includeUnstaged: false`, optional "Stage all & Commit" toggle (`includeUnstaged: true`), and **Push** (`MSG.GIT_PUSH`).

## Task 4: Unit tests, real packaging verification, and Stage 1 owner gate

- [ ] Write `packages/mobile/src/lib/mobile-client.test.ts`: origin-bound Bearer + `taskflow.mobile.<token>` subprotocol, backoff reconnect, `visibilitychange` wakeup, `4401` immediate unauthorized, abnormal handshake failure probing `GET /api/mobile/auth/status` distinguishing revoked vs unreachable.
- [ ] Write `packages/mobile/src/screens/PairScreen.test.tsx` (happy-dom, run solo): hash extraction, `replaceState` scrubbing, token storage.
- [ ] Write `packages/mobile/src/screens/NewTaskWorktree.test.tsx` (happy-dom, run solo): disabled worktree (`enabled: false`, `path: null`) launches immediately without waiting; delayed init defers `SESSION_CREATE` until `TASK_UPDATED` sets `worktree.path`; nonzero init exit, init timeout, AND worktree creation failure (`worktree.setupError`) abort auto-start and require explicit `MSG.TASK_DISABLE_FAILED_WORKTREE` fallback before launching in main checkout; reopening a Disabled root in `WorkspaceScreen` when only an archived subtask remains Failed (via `MSG.TASK_LIST_ARCHIVED`) still renders the recovery button.
- [ ] Write `packages/mobile/src/components/MobileGitSheet.test.tsx` (happy-dom, run solo): commits 1 staged file with `includeUnstaged: false` leaving 1 unstaged file untouched, and fetches per-file diff via `MSG.GIT_DIFF_FILE`.
- [ ] Clean packaging, real Electron spawn & cross-platform quit verification:
  - Build and launch the packaged Electron app (NOT manually injecting `TASKFLOW_MOBILE_DIR`, with `TASKFLOW_CONFIG_DIR=<temp>`, `TASKFLOW_DEV=1` to enable the loopback `/mobile/*` gate on a fresh config, and `TASKFLOW_UI_URL` **unset** so `backend-manager.ts` launches the packaged compiled backend binary!) on **each supported OS** (macOS locally during this session; Windows and Linux via CI / platform build runners before any Windows/Linux release):
    - Verify fresh `Resources/mobile/index.html`, `manifest.webmanifest`, `THIRD_PARTY_LICENSES.txt`, and `Resources/THIRD_PARTY_LICENSES.md` exist in the packaged artifact.
    - Verify packaged Electron spawns its bundled `taskflow-backend` binary and serves `GET /mobile/`, `/mobile/manifest.webmanifest`, and `/mobile/THIRD_PARTY_LICENSES.txt` with `200` and CSP headers.
    - On **Windows** (packaged app), start an SDK session with an active turn + pending approval, trigger normal Electron app quit, and assert the bundled backend exits cleanly via `POST /api/system/shutdown` (leaving refs marked `"interrupted"` and logs drained) BEFORE the 5 s `kill()` fallback fires.
  - Clean up `electron/release` and temp dirs afterward.
- [ ] End-to-end mobile viewport check (`390x844`, DPR 2) via `taskflow-cli browser open` + Playwright against a sandbox backend: pair via `/mobile/pair#code=...`, verify Home, New Task, New SDK Session, live chat + approval card, Mobile Git Sheet, zero horizontal overflow, and `16px` input font size. Stop sandbox server and remove temp dirs.
- [ ] **Stage 1 owner gate:** record Stage 1 commit range, packaging results, and verification evidence in `handoff.md` and stop the chain for the owner to test on their real iPhone over Tailscale before approving Stage 2.

## Verification & commit

```bash
bun run build:mobile
bun test packages/mobile/src/lib/mobile-client.test.ts
bun test packages/mobile/src/screens/PairScreen.test.tsx
bun test packages/mobile/src/screens/NewTaskWorktree.test.tsx
bun test packages/mobile/src/components/MobileGitSheet.test.tsx
bun run --filter @taskflow/mobile typecheck
bun run --filter @taskflow/backend typecheck
bun run --filter taskflow typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(mobile): add Mobile Companion PWA, git sheet, and Electron packaging`
