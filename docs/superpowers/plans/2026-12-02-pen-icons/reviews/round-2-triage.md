# Round 2 triage

Reviewer: gpt-6.2-sol (Codex, Mode B). Each finding was checked against the code by Claude.

## Blockers

- B1 light-export test expects `bst-chevron-light-` in `light/chevron.svg`: **confirmed**. `chevron` (`art.ts:137`) is one line; ids come only from hatch clips and `clear` masks (`render.ts:136-137`, `:166`), and today's `chevron.svg` has no `id=`. Fix: the test picks the first `TASKFLOW_LIGHT_IDS` entry whose regular file has a `<mask` (survives every light variant, light-c included) and asserts its light file's ids all start `bst-<id>-light-`; `light/chevron.svg` is asserted only to differ from `chevron.svg`.
- B2 oxlint gate on `.gitignore`: **confirmed** (`bunx oxlint --max-warnings 0 .gitignore` → "No files found to lint", exit 1). Small fix: pass only changed `.ts/.tsx/.js/.mjs` files outside `assets/`; skip when none.

## Majors

- M1 other `icon-2xs` sites draw at 10 px: **confirmed**. `SearchPanel.tsx:164-213` (`CaseSensitive`, `WholeWord`, `Regex`, `ReplaceAll`, `Filter`, `h-3.5 w-3.5`), `SearchResults.tsx:84-181` (`Replace`, `ReplaceAll`, `X`, `h-3 w-3`), `NotificationPopover.tsx:146-154` (`ChevronRight`, `X`), `TaskHeader.tsx:379,398` (`CopyButton` → `Check`/`Copy` `h-3 w-3`, `copy-button.tsx:42`); `button.tsx:47` overrides them to `size-2.5`. Fix: candidates page adds 10 px for those ids; the owner's 8–10 px decision covers every `icon-2xs` site, listed in the plan index.
- M2 native menus hide the pin icons from an Electron visual check: **confirmed**. `TaskCard.tsx:370`, `TaskHeader.tsx:501`, `AgentDropdownMenu.tsx:242` render the web menu (with `Pin` / logos) only when `supportsNativeMenus()` is false (`native-menu.ts:24`), and Electron's preload exposes `showNativeMenu` (`preload.ts:277`). Fix: visual check includes a browser run of `dev:ui` with no native-menu bridge, both pin states, agent and Run menus.
- M3 preview regeneration needs Taskflow's `lucide-react`, which Section 3 removes: **confirmed**. Fix: Section 1 captures the Lucide and logo baselines into a committed fixture (`S/taskflow-baseline.json`, via `taskflow-preview.ts --capture-baseline`); the page reads only the fixture. Logo JSX attributes are converted to SVG names (`PiIcon.tsx:5` `strokeWidth`). Comparisons show the Pen drawing at the turn each Lucide name uses.
- M4 tray check skips sharp and tolerates a broken sips render: **confirmed**. `build.ts:31-66` falls back to sharp off macOS without rsvg-convert. Fix: render through all three branches by hand with `build.ts`'s arguments; every output must be correct at 18 and 36 px, else adjust the SVG (or the branch) before committing.

## Minors

- m1 `light-pens.ts` outside typecheck until Task 3: **confirmed**; moved to Task 1 with a `typecheck:assets` run.
- m2 hidden-instance coverage overstated: **confirmed**; visual check gains a CDP step hiding the first instance; the two-instance test asserts a mask id at both weights and clip ids on the regular one (light-c drops hatching).
- m3 spec keeps "optional weight" and "usual SVG/ARIA props": **confirmed**; amendment states `weight` is required and props are `name`/`weight`/`turn`/`className`/`aria-label`; Review Focus 5 separates the `tab-constants.ts` map (keeps wrapper components) from the name-valued sites.
