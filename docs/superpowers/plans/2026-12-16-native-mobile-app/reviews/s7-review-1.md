The mobile typecheck and all 243 mobile library tests passed, but the CLI alert and missing exit destination were reproduced with the real store. Native sheet layering and incomplete license notices also need changes before release.

Full review comments:

- [P2] Keep alert banners tappable above native sheets — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/alerts/AlertProvider.tsx:108-115
  When New Task or New Session is open, its native `pageSheet` modal sits above the root view where `AlertProvider` renders the banner. An approval can trigger a haptic while its banner remains untappable and expires behind the sheet. Render the banner in the active presentation layer and make its tap close the sheet before navigating, as required by the [alert tap rules](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L73-L77).

- [P2] Include notices for vendored native Markdown code — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/gen-licenses.ts:54-58
  The iOS Markdown pod compiles `cpp/enrmrkd` and `cpp/repair` from the bundled tarball, but the package-root scan includes only Software Mansion's MIT notice. It misses Martin Mitáš's parser notice and the Apache-2.0 notice for Vercel's remend port. Add explicit entries for the vendored code so the release satisfies the [third-party attribution requirement](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L243).

- [P2] Don't let terminal redraws cancel CLI completion alerts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:184-192
  If a CLI agent redraws its prompt after its completion hook reports `attention`, the backend broadcasts `source: "activity", status: "working"` for that output. With the real tray tracker and mobile store, that sequence cancelled the waiting alert even though no new turn started. Use hook status to decide whether a CLI completion is still valid, and keep the pending-request settle delay for SDK sessions ([CLI alert rules](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L54-L58)).

- [P3] Handle exit alerts whose workspace is no longer visible — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/alerts/AlertProvider.tsx:97-104
  An archived project with no active tasks stays in the sidebar only while it has a project session. Closing its last session emits an exit banner, but removes the workspace from `buildSidebar`; tapping the banner can then pop the current screen before `HomeSplit` silently drops the target. Check that the destination still exists before popping, and explain when it is no longer available ([exit tap rule](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L73-L76)).

- [P3] Scope swipe dismissal to the banner that was swiped — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/alerts/AlertBanner.tsx:43-48
  If another alert arrives during the swipe-out animation, the replacement's spring stops the old animation. React Native still calls the old completion callback with `finished: false`, and the unconditional `onDismiss` clears the replacement. Ignore interrupted completions and dismiss only the alert ID that started the swipe so newer alerts survive ([banner replacement rule](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L74-L76)).
