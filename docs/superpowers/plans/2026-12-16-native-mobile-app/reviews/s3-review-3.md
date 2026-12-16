Translucent overrides can render as fully opaque colors in supported imported themes. Workspace typechecks and all 40 focused tests passed; iOS behavior was not independently verified.

Review comment:

- [P2] Composite translucent theme overrides before dropping alpha — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/theme-build.ts:53-54
  `normalise()` accepts translucent CSS colors but passes them through `mixColors()`, which discards alpha. With Catppuccin Mocha and a valid `--secondary: rgba(255, 255, 255, 0.08)` override, I reproduced an opaque white button surface (`#ffffff`) instead of the subtle tint (`#30303f`) over the theme background. This breaks the [imported-theme color contract](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L183-L187). Composite translucent tokens over the surface they’re drawn on before deriving opaque colors and checking contrast.
