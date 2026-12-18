# Handoff: BST and Journal Themes (TSK-16)

Index: `../2026-12-18-bst-journal-themes.md`. Section: `01-themes-and-light-support.md`. TaskTray: `TSK-16`.

## Next step

Ready for owner visual check on desktop (Baby Sleep, Journal Dark, Journal Light across sidebar, terminal, Monaco, Markdown/Wiki, dialogs) and mobile (iOS light/dark live theme switch). Confirm theme names (`Baby Sleep`, `Journal Dark`, `Journal Light`) and whether the owner wants any palette tweaks.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan written | done 2026-12-18 | `4f2f1ac8` |
| – | Plan review (`gpt-6.2-sol`) | done: R1 (1 blocker, 4 majors, 2 minors) + R2 (0 blockers, 3 majors, 3 minors), all folded | `4f2f1ac8` |
| 1 | Bundled themes + light-theme support | done 2026-12-18 | `82fe8aff` |
| – | Diff review (`gpt-6.2-sol`) | R1 done: 4 P2 (3 confirmed & fixed, 1 kept by design for bundled-ID contract); R2 running on fix commit | pending |

## Diff Review R1 Triage

- **Confirmed & fixed**:
  - Destructive foreground contrast in existing dark themes (Gruvbox Dark `#282828` on `#cc241d` = `2.69:1`): `deriveTheme` now resolves a readable `--destructive-foreground` (>= `4.5:1`), and destructive button/badge dark hover uses `dark:hover:brightness-105` (all 17 bundled themes >= `4.52:1` at rest and >= `4.63:1` on hover).
  - Markdown ordered-list numbers & muted prose tokens in dark themes (Nordic `#3b4252` = `1.45–1.68:1`): scoped `.markdown-preview` `--tw-prose-*` overrides to `:root[data-theme="light"] .markdown-preview`.
  - Schedule failure alert in dark themes (Gruvbox Dark red-on-tinted-dark = `3.07:1`): message text uses `text-foreground` (`12.23:1` Gruvbox Dark, `10.1:1` Journal Light) inside `border-destructive/40 bg-destructive/10`.
- **Declined by design**:
  - Legacy imported-theme ID collision migration: `ThemeService` intentionally gives bundled IDs precedence over `<id>.json` files in `themesDir` (tested in `packages/backend/tests/services/theme-service.test.ts:97`); older-host mobile compatibility is already handled by host-record precedence and host-list fetch checks in `packages/mobile/src/lib/theme-pick.ts`.

## Key Facts

- Source palettes read from `/Users/kuindji/Projects/BearingKind/baby-sleep` (BST) and `/Users/kuindji/Projects/BearingKind/journal` (Journal), both at `0b06699ac`.
- All checks green: 97 focused tests (shared, backend, UI, mobile), `bun run typecheck`, `bun run lint` (0 warnings/errors), `packages/ui` Vite production build, `bun fmt`.
