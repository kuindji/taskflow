Alert taps can interrupt submitted task creation or open the wrong workspace, CLI completions can go unannounced, and the iOS release is missing a required third-party notice. The mobile typecheck and all 245 mobile library tests passed; native UI behavior was not tested on a device.

Full review comments:

- [P2] Preserve task creation when opening an alert — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/HomeSplit.tsx:170-172
  If the user taps an alert while New Task is waiting for a worktree, closing the sheet cancels `TaskLaunchFlow` and unsubscribes from the worktree update. The task and worktree still get created, but the selected agent never launches. Preserve the submitted flow across the alert-driven dismissal so it can finish without replacing the alert destination.

- [P2] Include glog’s redistribution notice in the iOS app — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/gen-licenses.ts:144-146
  The iOS Release build embeds `ReactNativeDependencies.framework`, which contains glog. Glog’s license requires binary distributions to reproduce its copyright notice and disclaimer. The generator walks npm manifests and adds a few explicit notices, but neither its generated output nor `THIRD_PARTY_LICENSES.md` includes glog’s notice. Add the notice for the shipped version and check the other embedded frameworks for the same gap.

- [P2] Seed CLI alert tracking when connecting mid-turn — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:200-206
  If the user opens the app while a hooked CLI agent is already working, the initial snapshot can show `working`, but `hookStatusBySession` stays empty because the original hook event preceded the connection. When the agent finishes with the app in the foreground, its `attention` hook updates the pill but produces no banner. Seed the detector with authoritative hook state when connecting; the activity-derived pill status is not a safe substitute.

- [P3] Resolve the session’s current workspace when tapping an alert — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/alerts/AlertProvider.tsx:97-101
  On a two-pane layout, if the desktop moves an alerted session to another workspace before the banner is tapped, the tap still selects the original workspace. `activeTabFor` rejects the moved session ID there and falls back to an unrelated tab or an empty pane, even though the request is still pending. Resolve the current workspace from the session ID at tap time; keep the captured workspace for exit alerts.
