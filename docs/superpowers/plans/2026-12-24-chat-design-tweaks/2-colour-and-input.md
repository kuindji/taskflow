# 2. Colour and input box

Spec parts 2 and 3 (TSK-80, TSK-81). One commit at the end.

## Task 3: Row and message colours

**Files:** modify `packages/shared/src/types/theme.ts`, `packages/shared/src/themes/bundled/baby-sleep.json`, `packages/ui/src/hooks/useTheme.ts`, `packages/ui/src/lib/theme-colors.ts`, `packages/ui/src/components/sidebar/{ProjectGroup,TaskCard}.tsx`, `packages/ui/src/components/panels/FileTree.tsx`, `packages/session-ui/src/components/{SdkTimeline,SdkComposer,SdkSlashMenu}.tsx`; tests `packages/shared/tests/themes/derive.test.ts`, `packages/ui/src/hooks/useTheme.test.tsx` (create if missing).

**Produces:** five **optional** keys in `CssVariables`. `deriveTheme` gives them no default and only Baby Sleep sets them. Each use falls back to today's colour, so other themes can't change:

| Variable | Baby Sleep |
|---|---|
| `--message-fill` | `color-mix(in srgb, var(--foreground) 9%, var(--card))` |
| `--message-border` | `transparent` |
| `--row-selected` | `color-mix(in srgb, var(--foreground) 10%, transparent)` |
| `--row-hover` | `color-mix(in srgb, var(--foreground) 5%, transparent)` |
| `--row-ring` | `color-mix(in srgb, var(--foreground) 14%, transparent)` |

They must have no default: `htmlRenderThemeFromCssVariables` parses every variable of the default theme as a plain colour and throws on `var()` or `color-mix()`.

- [ ] **Step 1: Write failing tests.**
  - Baby Sleep resolves to the five values; every other bundled theme has none of the keys.
  - `useTheme`: going from Baby Sleep to Dracula removes all five from the root element.
  - `htmlRenderThemeFromCssVariables` with Baby Sleep's variables doesn't throw and returns none of the five.
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Implement.** `useTheme` removes the optional keys a theme doesn't set. The helper in `deriveUiColors` that reads `css[name]` takes only required keys, or it stops compiling. Then, with `X` for the use's old colour, write each as `var(--row-…, X)`:

| Where | Variable | X (today) |
|---|---|---|
| Message bubble | `--message-fill`, `--message-border` | today's two mixes |
| `ProjectGroup`, `TaskCard` active, `TaskCard` active on hover | `--row-selected` | accent 15% |
| `ProjectGroup` with its menu open | `--row-hover` | accent 8% |
| `ProjectGroup`, `TaskCard` hover | `--row-hover` | accent 5% |
| `FileTree` focused or menu open | `--row-selected`, `--row-ring` | accent 20%, 40% |
| `FileTree` folder hover | `--row-hover` | accent 10% |
| Slash menu row, chosen option and model in session options | `--row-selected`, `--row-ring` | accent 16% over the card, 35% |

  Tailwind's `/15` mixes in oklab: use `color-mix(in oklab, var(--accent) 15%, transparent)` there, so the fallback is the same colour. Drop targets, badges, links, the working dot and the plan option keep their colours.
- [ ] **Step 4: Run at the same time**, one file per command: theme tests, `packages/shared/src/utils/html-render/html-render.test.ts`, `packages/backend/src/services/html-render/__tests__/baseline-theme.test.ts`, `SdkComposer.test.tsx`, the `FileTree` and sidebar tests.

## Task 4: Input box

**Files:** modify `packages/session-ui/src/components/SdkComposer.tsx`.

- [ ] **Step 1: Inner border, normal state.** Rest: `color-mix(in srgb, var(--card) 88%, var(--foreground))`, which is 5% foreground over the fill. Focus: `var(--card) 79%`, which is 15%. Remove the 3px focus ring; keep the inset highlight and both drop shadows. Plan mode and drag-over stay as they are; drag-over must also win while the field is focused.
- [ ] **Step 2: Stop.** In its compact and "Stopping…" forms: fill `color-mix(in srgb, var(--foreground) 8%, var(--card))`, hover 13%, border 14%. The square stays `--composer-tone`. Force Stop stays red.
- [ ] **Step 3: Gear gap.** Move the options button left, only while it isn't the plan pill, starting from `-ml-1.5`. Render the real `SdkSessionView` in a throwaway Vite page with a fake transport (its subscribe answer must be `{ kind: "snapshot", snapshot }`, or it resubscribes forever) and measure from pixels: box edge to paperclip drawing, paperclip drawing to gear drawing. Adjust until they differ by at most 0.5px. The hover circles may overlap.
- [ ] **Step 4: Look** at Baby Sleep, Journal Dark and Journal Light in that page: rest, focus, running, plan mode. Keep the page uncommitted for section 3 and write its path and start command in `handoff.md`; section 3 recreates it from there if it is gone.
- [ ] **Step 5: Checks and commit:** `feat(chat): neutral Baby Sleep tints and a calmer input box (TSK-80, TSK-81)`. Update `handoff.md`.
