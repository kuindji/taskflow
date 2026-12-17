The patch misses a CLI completion alert in a reproducible connection sequence and shows an incomplete license entry for bundled code. The mobile typecheck and all 29 existing detector tests passed.

Full review comments:

- [P2] Preserve the working snapshot until the first CLI hook — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:207-213
  If the app connects while a CLI turn is `working`, then the terminal goes quiet before the completion hook arrives, the activity event overwrites the store status with `attention`. With no prior hook cached, the completion hook reads that overwritten status and never schedules the waiting banner. I reproduced this with `working` snapshot → activity `attention` → hook `attention`. Preserve the working baseline when processing the first activity transition so the quiet spell does not mask the real completion ([alert plan](docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md#L56)).

- [P2] Include the full Apache 2.0 text for remend — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/gen-licenses.ts:153-156
  The iOS app compiles the vendored remend port, but its generated license entry displays only the 12-line attribution header and a URL from `LICENSE.remend`, not the Apache 2.0 terms. Keep the Vercel attribution and include the full license text in that entry, as the generator already does for folly and ZXingObjC.

- [P3] Keep foreground banners non-modal for VoiceOver — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/alerts/AlertProvider.tsx:138-138
  On iOS, `FullWindowOverlay` defaults its accessibility container to modal. While a banner is visible, VoiceOver users lose access to the underlying screen or sheet even though sighted users can keep interacting with it. Pass `unstable_accessibilityContainerViewIsModal={false}` so the banner remains accessible without blocking the rest of the interface.
