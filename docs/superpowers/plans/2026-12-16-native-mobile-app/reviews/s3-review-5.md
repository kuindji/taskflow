A stalled pairing response can leave the scaffold gate waiting without an app-level deadline, and two supported theme inputs render incorrectly. Mobile typecheck, lint, and 113 focused tests passed; iOS device behavior was not verified.

Full review comments:

- [P2] Bound the pairing HTTP request — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/dev/LoopbackPairCheck.tsx:54-54
  If the dev backend accepts the pairing POST but stalls before completing its response, the gate stays on “pairing…” until the transport gives up. The 15-second deadline starts only after `exchangeMobilePairCode()` returns, and retrying leaves the first request running. Use an abortable deadline for the HTTP exchange so the [loopback gate](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L137-L140) can report the failure and be retried cleanly.

- [P3] Composite translucent text over its own surface — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/theme-build.ts:140-144
  For an imported dark theme with `--secondary: #e0e0e0` and `--secondary-foreground: rgb(0 0 0 / 70%)`, the button label resolves to `#09090e` instead of `#434343` because `token()` flattens the text against the page background rather than the button fill. The intended color already passes 4.5:1, so contrast correction should leave it alone. Composite foreground tokens over their resolved surfaces before applying the [per-surface contrast checks](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L159-L164).

- [P3] Clamp signed RGB channels instead of rejecting them — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/themes/color-utils.ts:50-50
  A custom override such as `--background: rgb(34 53 -2)` renders as `#223500` on desktop because CSS clamps the negative channel to zero. The new parser rejects the value, so the mobile builder silently restores the base background instead. Accept signed channels and clamp them at both ends of the range to honor the [RGB override contract](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L43-L47).
