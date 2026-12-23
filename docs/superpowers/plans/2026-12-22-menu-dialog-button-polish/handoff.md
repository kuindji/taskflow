# Handoff

## Status

- Owner picked look A ("Quiet") and approved the spec on 2026-12-22.
- Owner on 2026-12-22: after the plan is written and reviewed, go straight to implementation without asking. Claude implements, Sol reviews, chained in Taskflow.
- Plan review by Sol. Round 1: 10 findings, all confirmed. Round 2: 7, all confirmed. Most came from keeping closed Radix content mounted for the fade, so that approach was dropped for an inert copy (Section 1, Task 1). Round 3: 6 P2, all details of the copy, all fixed in the plan. No round 4: Section 1 gets Sol's review on the real code. Left as a follow-up: the media and approval menus in `session-ui` never register as overlays, so a browser view beside them can cover them. True before this work too.
- Section 1: done. Commits `4072b4b2`..`0bdcf496`. Five review rounds by Sol, 10 findings. Eight were handled: seven fixed, plus one whose cause was wrong but whose colours were improved anyway. The two from round 5 were judged minor by Claude and left, see Known minor issues. 467 tests in 72 files passed before the last two fixes; after them, the tests of the changed parts, type check and lint. Nothing has been looked at in the running app yet: that is Section 4.
- Sections 2–4: not started.

**Next step:** Section 2.

## Facts

- Worktree: `/Users/kuindji/Projects/taskflow/.worktrees/dialog-button-design-polish`, branch `task/dialog-button-design-polish`. Stay in it.
- Lint is a no-op in worktrees, because the config ignores `.worktrees`. Use: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- Format only your own files: `bun fmt <paths>`. A bare `bun fmt` rewrites the repo.
- Menus had their closing animation removed on purpose in `9ed4bbb4`, because of `overlayRects()`. Section 1, Task 1 keeps the fading copy registered instead.
- Menus and dialogs render in `document.body`, outside the element carrying the interface font from Settings. They stay in the system font (owner was told, didn't object).
- The icon rule `[&_svg:not([class*='size-'])]:size-*` beats `h-3.5 w-3.5` at call sites, so icon size is set by the primitive.
- `--ansi-comment` is contrast-corrected per theme in `packages/shared/src/themes/derive.ts`. `--destructive-text` and `--accent-button-foreground` come from `deriveUiColors` (Section 1, Task 2).
- Sandboxed backend: `TASKFLOW_CONFIG_DIR=<absolute scratch dir>` and `TASKFLOW_PORT_FILE`, seeded by `packages/mobile/scripts/dev-seed.ts`. A bare `TASKFLOW_DEV` shares the owner's real data. UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file), and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Approved values as live CSS: variant `.a` in `/tmp/tf-preview/build.py`, if it still exists. Its delete colours were replaced (see the spec).
- From Section 1, ready for 2 and 3:
  - `components/ui/overlay-styles.ts` holds the shared strings. `overlay-shadow` and `dialog-shadow` are utilities in `global.css`. `dialog-shadow` has no user yet, so it isn't in the built CSS.
  - `--destructive-text` and `--accent-button-foreground` are set by `useTheme`, with classes `text-destructive-text` and `text-accent-button-foreground`.
  - Write opening motion as `data-[state=open]:animate-in`, not plain `animate-in`: Radix Presence keeps a closing surface mounted if it sees its animation change. This applies to dialogs and backdrops too.
  - `text-ansi-comment` is only readable (4.5:1) on plain card and background. On `foreground/8` it drops to about 4.1 in some themes, so muted text on a highlighted row or a secondary button must turn `foreground`.
  - The fading copy has no `data-slot` and no `data-state`. Its content still matches `[role=menuitem]` and the like for 90ms.
- Run tests from the repo root. From `packages/ui` the DOM preload is missing and everything fails. `MarkdownPane.edit.test.tsx` once failed in teardown (`Backend local was detached`) under parallel load, and passes alone.
- For Section 4, to look at in the app: a clicked row loses its highlight as the fade starts, because the copy can't hold focus. If it looks like a flicker, highlight with `data-highlighted:` instead of `focus:`.

## Deviations in Section 1

- `leaveExitGhost(el, snapshot, onRemoved)`: the snapshot comes from `captureExit(el)`, because scroll offsets are lost once the element leaves the document.
- The copy also drops `data-slot`, or `isDialogOpen()` would block shortcuts during the fade.
- A picker rendered inside a dialog (`PopoverContent container`) leaves its copy inside the dialog while the dialog stays, and in the body above the dialog's copy when both close.
- Sidebar popovers (notifications, dev servers): muted details moved to `text-ansi-comment`. Their text sizes are untouched.
- Added `menuLabel`, `menuSubTrigger`, `popoverRow` and `popoverRowSelected` to the shared strings. Picker rows got a focus ring, and the pickers' "Loading" and "No matches" lines are 12px too.

## Known minor issues, left on purpose

- Close a picker and then its dialog within 90ms: the picker's copy disappears early, and stays registered until its timer ends, about 100ms longer.
- Close a picker while its dialog is still opening: the copy can shift by the dialog's remaining drift. With Section 3's 5px rise that is 5px at most.

## Log
