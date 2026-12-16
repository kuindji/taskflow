The mobile theme builder leaves several text pairs below the contrast floor on a supported imported theme, and the pairing gate can report a stale result. Workspace typechecks, lint, and 115 focused tests passed; iOS device behavior was not independently verified.

Full review comments:

- [P2] Enforce contrast for primary, accent, and destructive labels — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/theme-build.ts:155-163
  `buildMobileTheme()` returns these labels without the contrast correction applied to secondary labels. With the scaffold plan’s gray-on-gray fixture, I measured 1.26:1 for primary text and 1.13:1 for accent and destructive text, making those labels hard to read. Apply `ensureContrast()` against each label’s own fill and extend the existing fixture to cover all three pairs, as required by the [per-surface text rule](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L175).

- [P3] Prevent overlapping pairing checks from overwriting results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/dev/LoopbackPairCheck.tsx:47-49
  Both the keyboard submit action and the button can start another check while one is pending. If the first socket stalls and a retry with a fresh link succeeds, the first check’s later timeout replaces the successful `SYSTEM_INFO` result with a failure. Guard both entry points while a check is running, or cancel and retire the previous check before starting another.

- [P3] Accept valid signed alpha and leading-dot RGB channels — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/themes/color-utils.ts:50-51
  The RGB parser rejects valid overrides such as `rgba(255,255,255,+.08)` and `rgb(.5% 50% 0%)`, so mobile silently restores the base token. I verified that removing the `+` or adding the leading zero makes the same colors apply. Use a common CSS number pattern for channels and alpha, retaining their separate scaling and clamping, to honor the [RGB override contract](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L43-L47).
