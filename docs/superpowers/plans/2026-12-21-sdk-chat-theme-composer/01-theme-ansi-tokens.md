# Section 1: Theme ANSI Tokens (`shared`, `ui`, `mobile`)

## Files

- `packages/shared/src/types/theme.ts`
- `packages/shared/src/themes/derive.ts`
- `packages/ui/src/styles/global.css`
- `packages/mobile/src/lib/theme-build.ts`
- `packages/mobile/src/lib/theme-build.test.ts`

## Changes

1. **Shared contrast helper (`packages/shared/src/themes/color-utils.ts` & `packages/shared/src/index.ts`):**
   - Add `ensureContrast(color, surfaces, floor, toward)` (reused by both `deriveTheme` and `buildMobileTheme` — zero duplication).
2. **`packages/shared/src/types/theme.ts` (`CssVariables`):**
   Add:
   - `"--ansi-red": string`
   - `"--ansi-green": string`
   - `"--ansi-yellow": string`
   - `"--ansi-blue": string`
   - `"--ansi-magenta": string`
   - `"--ansi-cyan": string`
   - `"--ansi-comment": string`
3. **`packages/shared/src/themes/derive.ts` (`deriveTheme`):**
   - Compute contrast-safe `--ansi-{red,green,yellow,blue,magenta,cyan}` (`>= 4.5:1` against `[background, card, tintOnCard, tintOnSecondary]` using `ensureContrast`), and `--ansi-comment` (`>= 4.5:1` against `[background, card]` from `--muted-foreground`).
   - Respect `source.overrides` when explicitly provided; recompute `--success-foreground` with `readableForeground` when not overridden (matching `--destructive-foreground`).
4. **`packages/shared/src/utils/html-render/theme.ts`:**
   - Exclude `name.startsWith("--ansi-")` in `htmlRenderThemeFromCssVariables` so HTML render payloads stay consistent across desktop, mobile, and backend baselines.
5. **`packages/ui/src/styles/global.css`:**
   - In `@theme inline`, bind `--color-ansi-{red,green,yellow,blue,magenta,cyan,comment}` to `var(--ansi-*)`.
   - In `:root`, set Catppuccin Mocha fallback values for `--ansi-*`.
6. **`packages/mobile/src/lib/theme-build.ts` (`MobileTheme` & `buildMobileTheme`):**
   - Import shared `ensureContrast` from `@taskflow/shared`.
   - Honor `css["--ansi-*"]` overrides via `token()` and enforce `TEXT_FLOOR` (`4.5:1`) on `ansiRed`, `ansiGreen`, `ansiYellow`, `ansiBlue`, `ansiMagenta`, `ansiCyan` against `[background, card]` AND their badge/card tint surfaces.
   - Add `userBubble` (`mixColors(accent, background, 0.13)`), `userBubbleBorder` (`mixColors(accent, border, 0.35)`), `userBubbleForeground` (`>= 4.5:1` on `userBubble`), `planAccent`, `planTint`, `planBorder`, `questionAccent`, `questionTint`, `questionBorder`.
7. **Tests:**
   - Add desktop contrast test in `packages/shared/src/themes/derive.test.ts` verifying all 17 bundled themes achieve `>= 4.5:1` for `--ansi-*` (on background, card, badge tint, inline-code tint), `--ansi-comment` (on background & card), `--success-foreground` on `--success`, and user balloon text on `mixColors(accent, background, 0.13)` (including imported light themes).
   - Extend `packages/mobile/src/lib/theme-build.test.ts` to assert `>= 4.5:1` on all new mobile chat tokens across all 17 bundled + imported themes.
