# Handoff: Attention screen (TSK-65)

**Status:** done and merged into `main` 2026-12-23. The version bump and TestFlight wait for the owner.

Read the plan index, then only your section's file, then the parts of the spec it covers. Line numbers drift; go by names.

## Facts

- The owner decided: SDK chats only, everywhere (2026-12-23); each app builds the list and the backend adds times (approach A).
- The phone never clears a CLI session's `attention`, which is why CLI sessions would have filled the list. Out of scope.
- `input` is never sent on the wire. It is derived from the pending count by `displaySessionStatus`.
- A visit clears an outcome only on the backend; its status event then updates every client.
- Lint checks nothing inside a worktree. Use a copy: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json; bunx oxlint -c .oxlintrc.tmp.json <paths>; rm .oxlintrc.tmp.json`.
- Sandboxed backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend. Headless Chrome with its own `--user-data-dir`, over CDP.
- Metro started with nohup doesn't hot-reload: relaunch the app after edits.
- Never bring an app to the front. One simulator at a time, muted, shut down afterwards.
- Failing before this work: `flow-runner` "pauses and marks the action failed if session launch fails", at times the `wiki-index` watcher tests, `sim-tab-store` "atomic rekey…" when all UI stores run together, one test each in mobile's `HtmlRender.test.tsx` and `ChatFeed.test.tsx`.

## Plan review (Sol, 2026-12-23)

Two rounds: fifteen findings, thirteen taken. The fixes after round two were not reviewed again. Declined, both for the same reason: hiding or marking rows for the moment between a reconnect (desktop) or a retry (phone) and the fresh status list. The dots show the same data in that moment.

## What Section 1 left for the apps

- From `@taskflow/shared`: `attentionOf`, `sortByAttention`, `attentionReasonText`, `shortElapsed`, `UnseenOutcome`, `Attention`.
- Wire: `outcomeAt` on `SESSION_STATUS`, `since` on `SDK_PENDING_REQUESTS_CHANGED`, `since` and `outcomeTimes` in the pending list. All optional.
- Checks: backend suite in parts 63 s, typecheck and lint clean. Failures: `startFlow` "pauses and marks…" (known), and once `GitService` "throws when the path is not a git repository" (5 s timeout under load; passes alone).

- `session-sdk.test.ts` can fail on a busy machine: "concurrency: moveSession racing…" waits on a 15 ms sleep, and slow tests hit the 5 s limit. Run it alone before looking for a bug.

## What Section 2 left for the apps

- The icon name `attention` is in `plugin-icons.ts`. Mobile lists its own in `scripts/pen-icons/mobile-manifest.ts` (`MOBILE_PLUGIN_ICONS`) and generates from that.
- `packages/ui/src/components/sidebar/attention-rows.ts` is the desktop join: one `add` per session, the place text, then `sortByAttention`. Mobile's `session-lookup.ts` already has a task name helper.
- An open overlay, tooltips included, holds the "seen" visit on desktop. The popup gave the focus back to its button, the tooltip opened, and the opened chat stayed in the list. Fixed with `onCloseAutoFocus`. The notifications popup has the same focus return, unfixed.
- Archived projects' chats are listed on desktop, because `openSession` can open them.
- Checks: all 179 UI test files, one process each (only the known `WebSocketProvider` timeout), typecheck, lint, `build:ui`.
- Checked in headless Chrome against a sandboxed backend with four real chats: rows, order, times after a reload, a row leaving after a visit, the empty text, one dark and one light theme, every toolbar button at 180 px.

## What Section 3 left

- `lib/attention-list.ts` joins the sidebar's sections into rows; `PillModel.attention` holds the reason and time. `sidebar/useSidebarSections.ts` is shared by `HomeSplit` and `HomeRoute`. Test makers for projects, tasks and sessions moved to `lib/sidebar-test-fixtures.ts`.
- iOS 27's tab bar ignores a badge colour set on an item, so it is set through the bar's appearance.
- Checked on simulators with real waiting chats. iPhone: badge, rows, tap, Back, a finished row leaving, and a chat opened from Attention keeping the tab when the window widens (rotation to landscape gives two panes). iPad: the chat beside the list, selection kept on badge changes, a row tap closing the Chats panel over the chat, an alert tap going to Projects, four labels at the narrowest sidebar, empty, unreachable, reconnecting (rows stay) and failed-load states.
- Not checked: a light theme, large text sizes, a badge above 99, a real device.
- A clean backend stop clears its open requests first, so the list empties before "Reconnecting…". Only a sudden drop keeps the rows.
- Not from this work, not fixed: in iPhone landscape the shared header's fade covers the first points of the content, on Limits too.
- Checks: 78 test files of mobile, mobile-core and scripts, one process each (only the two known failures), typecheck, lint.

## What Section 4 found

- Whole suite: 359 test files outside the backend and TUI, one process each, plus the backend suite, typecheck, lint and `build:ui`. Only known failures are left: `startFlow` "pauses and marks…", and one test each in mobile's `HtmlRender.test.tsx` and `ChatFeed.test.tsx`. The 62 TUI files: one failure, `SessionController` "returns to interrupted after a failed resume…", which fails the same on `main`. Under a load of several hundred, `GitService`, `process stopper`, one `ClaudeSdkDriver` and one `Claude reader` test also failed; each file passes alone.
- Neon reviewed the whole branch: no P1 or P2.
- One sandboxed backend with desktop (headless Chrome) and iPhone simulator together: same rows, order, times and dots. An approval answered on the phone left both lists; a finished chat viewed on desktop left the phone's list. A CLI session in `attention` had its dot and was on neither list.
- Restart through `/api/system/restart`: the finished chat was still listed with its old time on both apps.
- Both apps against the backend from `main` (`6e3985df`): rows without times, open request first, and a viewed chat left both lists.
- Merge with `main`: the phone can open the Master workspace now, so its Attention tab lists Master chats too (checked on the iPhone simulator: listed, opened, answered, gone). Background chats (`isInternal`) are on none of the status lists, times included. A chat that waits for background work is `working`, so it isn't listed until its last turn ends.
- Not from this branch, not fixed: the phone's chat header shows an amber dot while a request is open, where the lists show blue. `RootNavigator` passes the raw status instead of `displaySessionStatus`.
- For an approval in a sandbox chat, ask for a `node -e` command: the owner's global Claude setting is `acceptEdits`, so edits don't ask.

## Simulator notes

- `taskflow://` and `exp+taskflow-mobile://` can open the older `com.kuindji.taskflow.mobile` that is also on both simulators. Use `com.bearingkind.taskflow.dev://expo-development-client/?url=…` for Metro, and pair by hand in Settings (decline the camera, then type the address and code).
- `TF iPad 12.9` opens apps in small windows, where agent-device's taps miss. For the run: `simctl spawn <udid> defaults write com.apple.springboard SBChamoisWindowingEnabled -bool NO` and the same for `SBMedusaMultitaskingEnabled`, then `launchctl stop com.apple.SpringBoard`. Both were deleted again afterwards.
- agent-device: a timed drag is `gesture pan x y dx dy ms`; `swipe` takes no duration.
- Start the sandbox backend with `env -i`, so this session's `TASKFLOW_*` variables don't reach it, and stop it by the pid that listens on its port.

## Working notes

- Check `uptime` first. The owner's other work can take the whole machine (load 60 on 12 cores on 2026-12-23); then run fewer checks at once.
- Commit only when every check passed: `cmd & cmd & wait` hides exit codes, so collect them per process.
- `findLast` isn't in the TypeScript target. Use `filter(…).at(-1)`.
- `WebSocketProvider.test.tsx` can hit its 5 s limit on a busy machine; `--timeout 30000` settles it.
- `bun test` needs the repo root as its folder, or the preload is missing and every UI test fails.
- `bun run build:ui` and Vite rewrite the tracked `packages/ui/src/pen-icons.d.ts` when an icon is added: commit it.
- zsh doesn't split `$FILES`: use `xargs`, or lint checks nothing.
- Prove a new assertion by breaking the code once, then restore the file from a copy.

## Deviations

- `AttentionRow.type` is `AgentType`, not `SessionRef["type"]`: only agents have SDK chats, and the row's icon needs an agent.
