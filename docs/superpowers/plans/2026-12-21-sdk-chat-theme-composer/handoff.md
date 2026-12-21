# Handoff: SDK Chat Theme & Autogrowing Capsule

Index: `../2026-12-21-sdk-chat-theme-composer.md`.
Spec: `../../specs/2026-12-21-sdk-chat-theme-composer-design.md`.

## Status

| # | Section | Status |
|---|---|---|
| – | Spec & Plan | done 2026-12-21 |
| – | Plan Review (`gpt-6.2-sol`) | done 2026-12-21: R1 (1 blocker, 5 majors, 1 minor) — all verified & folded |
| 1 | Theme ANSI tokens (`shared`, `ui`, `mobile`) | done 2026-12-21 |
| 2 | Desktop chat theme (`session-ui`) | done 2026-12-21 |
| 3 | Desktop autogrowing capsule (`SdkComposer`) | done 2026-12-21 |
| 4 | Mobile chat parity (`mobile`) | done 2026-12-21 |
| – | Diff Review (`gpt-6.2-sol`) | done 2026-12-21: R1 (1 P1, 4 P2, 2 P3) — all verified & fixed |

## Diff Review Triage

- **P1 (imported light themes `bg-card` contrast):** `deriveTheme` now falls back to `mixColors(fg, bg, 0.04)` for default `--card` whenever `ansi.black` flips polarity against `colors.background`; `derive.test.ts` asserts contrast on the rendered `--card` surface and `--card`-based user balloon.
- **P2 (narrow-pane work-group header clipping):** `WorkLogButton` uses `wrapLabel` with `headerTitle` + `preview` on line 1 and wrapping colored category chips below so live preview stays visible in narrow split panes.
- **P2 (running whisper contrast):** `Working…` / `Stopping…` / `Esc` whisper uses contrast-checked `--ansi-comment` (`>= 4.5:1` on `bg-card` across all 17 bundled themes).
- **P2 (selected composer options contrast):** Selected Model/Effort/non-Plan options use `text-foreground` on a subtle accent-tinted fill with an accent checkmark (`--ansi-accent`); Plan highlights in contrast-checked `--ansi-magenta`.
- **P2 (markdown heading contrast):** Added contrast-checked `--ansi-accent` (desktop) and `chatAccent` (mobile) for `h1`/`h2` headings so Posterpole & Gruvbox Dark stay `>= 4.5:1` while keeping every theme's signature accent hue.
- **P3 (todo badge label):** Renamed `todoCount` chip label from `tasks` to `checklist` / `checklists`.
- **P3 (Esc hint scoping):** Scoped `Press Esc to interrupt` whisper to textarea focus (`isTextareaFocused`).
