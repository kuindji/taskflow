# Section 7 review triage

Base `733df759`. Reviews: `s7-review-<k>.md`.

## Round 1

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The banner renders under native `pageSheet` modals (New Task, New Session): haptic but no tappable banner | **Confirmed** (both sheets are RN `Modal`s presented above the root view) | Banner renders in `FullWindowOverlay` (react-native-screens, its own window); every tap posts a `workspaceTarget`, and `HomeSplit` closes both sheets first (`reveal: false` when the iPhone opens the session screen itself) |
| 2 | P2 | Vendored native markdown code (md4c in `cpp/enrmrkd`, remend port in `cpp/repair`) lacks its notices | **Confirmed** (headers name Martin Mitáš; `LICENSE.remend` is Apache-2.0, Vercel) | `gen-licenses.ts` adds both entries from the installed package; `THIRD_PARTY_LICENSES.md` lists them |
| 3 | P2 | A CLI terminal redraw (`source: "activity"`, `working`) after the hook's `attention` cancels the waiting alert, and the settle check reads the store's activity status | **Confirmed** (onStatus cancelled on any non-attention status) | Activity statuses are ignored by the detector; the settle check uses the hook status for CLI sessions. Tests: redraw keeps the alert, hook `working` still cancels it |
| 4 | P3 | Exit alert for a project session whose workspace left the sidebar: the tap pops the stack and then does nothing | **Confirmed** | `findWorkspace` moved to `sidebar-model`; the tap checks the destination first and says "That workspace is no longer in the sidebar" |
| 5 | P3 | An interrupted swipe-out animation's completion clears the replacement banner | **Confirmed** (`start` callback ran on `finished: false`) | Dismiss only when `finished`, and only the alert id that was showing |

## Round 2

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | An alert tap closes New Task mid-launch; the sheet's effect cleanup cancels the `TaskLaunchFlow`, so the agent never starts | **Confirmed** | `NewTaskSheet` takes `keepRunningOnClose` (set by `HomeSplit` for an alert-driven close, cleared on the next open). On that close a flow in a self-finishing phase (creating, waiting-worktree, launching-session, disabling-worktree) keeps running detached and doesn't navigate; phases that wait for the owner are still cancelled |
| 2 | P2 | glog's (and other RN native libraries') binary-redistribution notices are missing | **Confirmed** (`ReactNativeDependencies.framework` bundles glog, double-conversion, SocketRocket, folly, fmt, boost, fast_float; Hermes is linked too) | New `THIRD_PARTY_LICENSES.md` section "React Native's native libraries" with each notice (headers from the framework, Hermes's pod LICENSE, SocketRocket's upstream LICENSE); `gen-licenses.ts` reads them into the licenses screen |
| 3 | P2 | A CLI session already working when the app connects never alerts: `hookStatusBySession` is empty | **Confirmed** (no hook state is sent on connect) | With no hook status yet, the CLI "after working" test falls back to the store's status from the snapshot. Test added |
| 4 | P3 | On two panes a session moved to another workspace before the tap opens the old workspace | **Confirmed** | The tap resolves the session's current workspace (`workspaceOfSession`) for session alerts; exits keep theirs |

Also from the simulator run: the licenses row's accessibility label included the chevron; it is now "Open source licenses".
