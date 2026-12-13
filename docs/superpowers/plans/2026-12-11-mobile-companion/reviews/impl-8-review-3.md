The Git sheet can push a branch other than the one displayed, and ordinary parent updates can make archived subtasks appear active. All 26 focused mobile tests, lint, and mobile, backend, and Electron typechecks passed, but targeted checks reproduced additional failures those tests did not cover.

Full review comments:

- [P1] Verify the displayed branch and index before Git writes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/MobileGitSheet.tsx:327-334
  If the desktop changes branches at the same path while the phone’s Changes sheet is open, the sheet still shows the old branch, but `GIT_PUSH` pushes the branch currently checked out on the host. Likewise, `Commit Staged` commits the live index, which may now include files the phone never showed. Checking `repoPath` alone cannot catch either change. Refresh and require review when the branch or staged contents differ from what the user saw.

- [P2] Restore subtasks only when the parent is actually restored — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/store/mobile-store.ts:128-137
  If mobile has loaded an independently archived subtask, an ordinary update to its active parent, such as a desktop rename, moves the child back to Home as active even though the backend still considers it archived. I reproduced this by applying a parent rename to the store. Conversely, a real CLI restore leaves uncached children missing because the HTTP route broadcasts only the parent. Use authoritative child updates or refetch on a restore instead of treating every active-parent update as a cascade.

- [P2] Start reconnecting when the heartbeat deadline expires — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/mobile-client.ts:701-709
  When a mobile network handoff leaves the socket unresponsive, the heartbeat timer only calls `WebSocket.close()`. A browser can remain in `CLOSING` while it waits for the close handshake, and the app stays `connected` with no retry armed until `onclose` fires. I reproduced that state with a socket that does not close immediately. Retire the timed-out socket and start recovery at the [10-second heartbeat deadline](docs/superpowers/plans/2026-12-11-mobile-companion/08-mobile-companion-pwa.md#L48).

- [P2] Reconcile the session list before retrying an uncertain launch — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/NewTaskSheet.tsx:134-137
  If the phone drops its connection after the backend creates an SDK session but before the reply arrives, the client rejects the request and the sheet offers Retry as if the launch had failed. Retrying sends a fresh `SESSION_CREATE`, starting a second agent for the same task. Distinguish a server-reported failure from a lost reply and reconcile the task’s sessions before retrying, or make the launch request idempotent.

- [P2] Discard diff replies after the user selects another file — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/components/MobileGitSheet.tsx:222-234
  If a diff is slow, tapping Files and opening a second file lets the first response overwrite the newer selection because the completion guard checks only the checkout. I reproduced the sheet switching back to the first file after the second diff had rendered; the Stage or Unstage button then targets the first file. Invalidate the pending request when the selection is cleared or replaced.

- [P2] Resolve composer models for the active Codex account — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/screens/WorkspaceScreen.tsx:109-116
  When a Codex session uses an explicit account different from the project default, Workspace queries `CODEX_MODELS` without that account and caches the result by agent type alone. The in-chat model picker can therefore show models unavailable to the running session and omit ones it supports, even though New Session queried the right account. Use the active session’s account and key the cache by the discovery inputs.

- [P2] Filter restored project sessions before broadcasting — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/project.ts:59-62
  Re-adding an archived project returns the existing record with its saved sessions intact. When main and dev share task data, the new `PROJECT_CREATED` broadcast can put another backend instance’s sessions into the mobile workspace even though `PROJECT_LIST` and the HTTP create broadcast filter them out. Apply `filterProjectSessions` to the WebSocket broadcast so the live view agrees with the snapshot.

- [P2] Discover the mobile dev backend in the Windows config directory — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/vite.config.ts:43-45
  On Windows without an explicit override, the backend writes its dynamically assigned port under `%APPDATA%\taskflow`, but the mobile proxy looks under `~/.config/taskflow`. It falls back to port 3001, so pairing and WebSocket requests miss the running backend by default. Reuse the platform-aware config directory resolver rather than maintaining a second lookup ([AGENTS.md:3](/Users/kuindji/.codex/AGENTS.md#L3)).
