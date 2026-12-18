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
| – | Diff review (`gpt-6.2-sol`) | done: R1 (4 P2: 3 fixed in `fd309cdd`, 1 kept by design for bundled-ID contract) + R2 (2 P2 + 2 P3, all fixed; R2 fixes not re-reviewed) | `fd309cdd` + final fix commit |

## Diff Review Triage

- **Round 1**:
  - Fixed: readable `--destructive-foreground` across all bundled themes (`deriveTheme`), light-scoped `.markdown-preview` prose tokens, `text-foreground` on schedule alert.
  - Declined by design: legacy user-import ID migration (`ThemeService` intentionally reserves bundled IDs as tested in `theme-service.test.ts:97`; older-host mobile compatibility is covered by host-record precedence and host-list fetch checks in `theme-pick.ts`).
- **Round 2**:
  - Fixed: recompute `--destructive-foreground` after `--destructive` override when `--destructive-foreground` is not overridden (`derive.ts`); use `text-foreground/80 hover:text-foreground` on schedule alert dismiss icon; set `--tw-prose-invert-bullets` / `--tw-prose-invert-counters` to `color-mix(in srgb, var(--foreground) 65%, transparent)` for crisp dark list markers across all themes; use `hover:ring-destructive/40 hover:ring-2` on destructive button/badge hover so fill/text contrast never drops.

## Key Facts

- Source palettes read from `/Users/kuindji/Projects/BearingKind/baby-sleep` (BST) and `/Users/kuindji/Projects/BearingKind/journal` (Journal), both at `0b06699ac`.
- All checks green: 98 focused tests (shared, backend, UI, mobile), `bun run typecheck`, `bun run lint` (0 warnings/errors), `packages/ui` Vite production build, `bun fmt`.
