# Handoff

## Status

- Owner picked look A ("Quiet") and approved the spec on 2026-12-22.
- Owner on 2026-12-22: after the plan is written and reviewed, go straight to implementation without asking. Claude implements, Sol reviews, chained in Taskflow.
- Plan review by Sol. Round 1: 10 findings, all confirmed. Round 2: 7, all confirmed. Most came from keeping closed Radix content mounted for the fade, so that approach was dropped for an inert copy (Section 1, Task 1). Round 3: 6 P2, all details of the copy, all fixed in the plan. No round 4: Section 1 gets Sol's review on the real code. Left as a follow-up: the media and approval menus in `session-ui` never register as overlays, so a browser view beside them can cover them. True before this work too.
- Section 1: done. Commits `4072b4b2`..`0bdcf496`. Five review rounds by Sol, 10 findings. Eight were handled: seven fixed, plus one whose cause was wrong but whose colours were improved anyway. The two from round 5 were judged minor by Claude and left, see Known minor issues. 467 tests in 72 files passed before the last two fixes; after them, the tests of the changed parts, type check and lint. Nothing has been looked at in the running app yet: that is Section 4.
- Section 2: done. Commits `7dcf68b1`..`e654ce6e`. Two review rounds by Sol, 6 findings, all confirmed and fixed. The last fix only put one icon back to its old colour, so there was no third round. Not looked at in the running app: that is Section 4. All 190 test files in `ui` and `session-ui`, type check and lint pass.
- Section 3: done. Commits `583ddb54`..`43fe0cfb`. Two review rounds by Sol, 6 findings, all confirmed: five fixed, one old bug left as a follow-up. The last fixes were one guard line and test cleanup, so there was no third round. The New Task, alert, shortcuts and Appearance dialogs were rendered in headless Chrome with the default theme: centring, the 5px rise, frame colours and spacing are right. The real app is Section 4. All 192 test files in `ui` and `session-ui` pass, apart from one flaky focus test (see Facts). Type check and lint pass.
- Section 4: done. Commits `3868d0aa`..`54875fd4`. Five review rounds by Sol: 6 findings in the first four, all confirmed and fixed, and the fifth was clear. Checked in headless Chrome and in a sandboxed Electron dev build. All 192 test files in `ui` and `session-ui` pass, apart from two that fail now and then on a loaded machine (see Facts). Type check and lint pass. The format check only names `SimPane.tsx`, as on main.

**Next step:** none. Stopped at the gate: the owner tries it. Merge, version bump and push are theirs to ask for.

## Facts

- Worktree: `/Users/kuindji/Projects/taskflow/.worktrees/dialog-button-design-polish`, branch `task/dialog-button-design-polish`. Stay in it.
- Lint is a no-op in worktrees, because the config ignores `.worktrees`. Use: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- Format only your own files: `bun fmt <paths>`. A bare `bun fmt` rewrites the repo.
- Menus had their closing animation removed on purpose in `9ed4bbb4`, because of `overlayRects()`. Section 1, Task 1 keeps the fading copy registered instead.
- Menus and dialogs render in `document.body`, outside the element carrying the interface font from Settings. They stay in the system font (owner was told, didn't object).
- The icon rule `[&_svg:not([class*='size-'])]:size-*` beats `h-3.5 w-3.5` at call sites, so icon size is set by the primitive.
- `--ansi-comment` is contrast-corrected per theme in `packages/shared/src/themes/derive.ts`. `--destructive-text` and `--accent-button-foreground` come from `deriveUiColors` (Section 1, Task 2).
- Sandboxed backend: `TASKFLOW_CONFIG_DIR=<absolute scratch dir>` and `TASKFLOW_PORT_FILE`, seeded by `packages/mobile/scripts/dev-seed.ts`. A bare `TASKFLOW_DEV` shares the owner's real data. UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file), and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- From Section 1, ready for 2 and 3:
  - `components/ui/overlay-styles.ts` holds the shared strings. `overlay-shadow` and `dialog-shadow` are utilities in `global.css`. `dialog-shadow` has no user yet, so it isn't in the built CSS.
  - `--destructive-text` and `--accent-button-foreground` are set by `useTheme`, with classes `text-destructive-text` and `text-accent-button-foreground`.
  - Write opening motion as `data-[state=open]:animate-in`, not plain `animate-in`: Radix Presence keeps a closing surface mounted if it sees its animation change. This applies to dialogs and backdrops too.
  - `text-ansi-comment` is only readable (4.5:1) on plain card and background. On `foreground/8` it drops to about 4.1 in some themes, so muted text on a highlighted row or a secondary button must turn `foreground`.
  - The fading copy has no `data-slot` and no `data-state`. Its content still matches `[role=menuitem]` and the like for 90ms.
- From Section 2, ready for 3:
  - `Button` sizes left: `default` 28px, `sm` 26px, `xs` 22px, `icon`, `icon-sm`, `icon-xs`, `icon-2xs`. `Input` and `SelectTrigger` have only `default` and `xs`. `buttonVariants` is no longer exported.
  - `AlertDialogAction` takes `variant="destructive"`. Radix joins a child's classes with the button's without merging, so colour classes on it don't reliably win.
  - `--muted-foreground` drops to 1.7:1 in some themes, and the raw `--destructive` to 2.7:1. On anything restyled use `text-ansi-comment` and `text-destructive-text`. In Deus `--muted` equals `--foreground`, so never put foreground text or icons on `bg-muted`. `text-destructive-text` isn't corrected for `bg-muted` either: the revert icon in `ChangesPane` keeps the raw red for that reason.
  - Buttons in a row with fields are `default` size (28px), footers `sm`.
- From Section 3, ready for 4:
  - The fading copy is now cloned in `captureExit`, while the overlay is whole, not a microtask later. React empties portals inside a closing dialog, so every select lost its value in the copy. Overlays open inside the dialog are taken out of its copy, since they get their own.
  - `hooks/useLastValue.ts` holds what a dialog shows while it fades. Forms reset in an effect once `open` is false, never in the close handler. Tests: `components/dialog-exit.test.tsx`.
  - The Monaco editor is disposed of when its element goes, not in the close handler.
  - To see dialogs without the app: a throwaway page in `packages/ui` served by `bunx vite`, opened in headless Chrome. It takes no focus from the owner.
- Run tests from the repo root, one process per file. The whole set takes about 45 seconds: `git ls-files 'packages/ui/src/*.test.ts*' 'packages/session-ui/src/*.test.ts*' | xargs -P 5 -n 1 bun test`. From `packages/ui` the DOM preload is missing and everything fails. The "swaps to a fallback input" test in `menu-primitives.test.tsx` fails now and then under parallel load, on the code before Section 3 as well (8 of 60 runs, 5 of 60 after). `MarkdownPane.edit.test.tsx` sometimes fails in teardown (`Backend local was detached`) under parallel load, and `SdkSessionPane.test.tsx` failed once in "visits its outcome". Both pass alone, and this branch touches neither.

## Deviations in Section 1

- `leaveExitGhost(el, snapshot, onRemoved)`: the snapshot comes from `captureExit(el)`, because scroll offsets are lost once the element leaves the document.
- The copy also drops `data-slot`, or `isDialogOpen()` would block shortcuts during the fade.
- A picker rendered inside a dialog (`PopoverContent container`) leaves its copy inside the dialog while the dialog stays, and in the body above the dialog's copy when both close.
- Sidebar popovers (notifications, dev servers): muted details moved to `text-ansi-comment`. Their text sizes are untouched.
- Added `menuLabel`, `menuSubTrigger`, `popoverRow` and `popoverRowSelected` to the shared strings. Picker rows got a focus ring, and the pickers' "Loading" and "No matches" lines are 12px too.

## Deviations in Section 2

- No button without a `variant` had to change: each is the one main action where it sits.
- Font and model pickers share `pickerTrigger` (`components/settings/picker-styles.ts`), with the fields' fill and padding, because they sit in the same rows.
- Settings rows with only a switch went from 32 to 28px, like the rows with fields.
- Labels in the task info panel and the archived task view stay as they were: the same style heads rows there that aren't fields.
- Buttons beside fields grew to 28px in Manage Machines, agent accounts and the flow input dialog.
- Select and picker chevrons lost their 50% opacity, which put them near 2:1. Muted and red text on buttons moved to the corrected colours. The delete icon in the schedule form hovers in a red tint.
- `SimPane.tsx` was never formatted with `bun fmt`. Left so, to keep the diff small.

## Deviations in Section 3

- More dialogs blanked out than the plan names. Also fixed: Commit, Add Project (path and error), Manage Backends (error), agent options, re-run action, delete account, mobile pairing, the expanded text editor, and a subtask form that turned into a task form.
- The command palette got the quiet row style too (12px, neutral highlight): the spec keeps the accent for the main button.
- Group headings in Keyboard Shortcuts, What Agents Can Do and the palette lost their uppercase. Tinted boxes there use the foreground at low opacity, not `bg-muted`.
- Notification details: Go to session is the main button, Dismiss is secondary.
- Commit: the pull request link is underlined foreground text, and the "Pull before committing" note is foreground too. Accent and info text measured 3.4:1 on the dialog in Posterpole.
- Scroll areas in New Task, Keyboard Shortcuts and What Agents Can Do no longer clip the focus ring, and their content lines up with the footer.
- Commit and Connect ignore replies that arrive after they were closed. An old bug found in review: a late failed push took over the next draft.

## Section 4: what was checked

- Baby Sleep and Journal Light: task, project and file menus, submenus to the right and to the left, new-session and machines menus, select lists, notifications, tooltip, every Settings section, Appearance, Schedules, Flows. Gruvbox Dark, Nordic and Posterpole: a menu, New Task and a delete confirmation.
- Dialogs, all seen open. In the app: `CommandPaletteDialog`, `SettingsModal`, `ScheduleManagementDialog`, `AppearanceDialog`, `KeyboardShortcutsDialog`, `NotificationPopover`, `FlowManagementDialog`, `NewProjectDialog`, `NewTaskDialog`, `AgentOperationsHelpDialog`, `FlowPanel`, `TaskCard`, `DialogHost`, `Workspace`. Rendered on their own with sample data: `UpdateDialog`, `ManageBackendsDialog` (empty list only), `FlowInputDialog`, `MissingLocationDialog`, `TrustHostKeyDialog`, `RenameProjectDialog`, `ConnectBackendDialog`, `confirm-delete-dialog`, `RemoveProjectDialog`, `MobileAccessSection`, `CommitDialog`, `AgentOptionsDialog`, `ForkProjectDialog`, `DeleteFileDialog`, `MoveFileDialog`, `RenameFileDialog`, `CreateFileDialog`, `monaco-editor-dialog`. Not opened: Settings' "Existing Data Found" alert, which uses the same parts as the others.
- 900×600 with long text: nothing clipped, footers reachable.
- Motion: every duration, easing and drift matches the spec. With Reduce Motion the drift is gone and the fade stays.
- The copy, frozen and compared pixel by pixel with the open state: identical for a menu, a scrolled dialog, Settings, New Task with text, and Schedules. None appears while something stays open.
- Focus and keys: Review focus 1 and 2 hold. Two Enters run a row once.
- Electron: in seven closes over a web page (menus and a dialog), the page came back about 10ms after the copy was gone, never during the fade.

Fixed there: the fading copy lost, on its first frame, the look of the hovered or focused row or field, icons shown through `group-hover`, and visible scrollbars, and an overlay closed while opening jumped to full opacity first (all in `keepLitStyles` in `exit-ghost.ts`); text in 22px buttons sat a pixel high; Cancel in Schedules was not the secondary button; Retry in Commit was indented; the help and expand icons above text areas were nearly invisible in Nordic; lint errors in `button.test.tsx`.

To drive the dev Electron without taking focus: launch it with Playwright's `_electron` and `-r` a hook that sets `app.setActivationPolicy("accessory")` and swaps in a `BrowserWindow` subclass that opens with `showInactive()`. The subclass must be named `BrowserWindow`, or `getAllWindows()` skips it.

## Follow-ups, not for this plan

- Pair Mobile Device: the copy button takes the focus on opening, so its tooltip covers Done. Old.
- Add Project: cancel while a folder is being added, reopen and pick another, and the first reply closes the form. Old, and needs three steps within one short local request.

## Known minor issues, left on purpose

- Close a picker and then its dialog within 90ms: the picker's copy disappears early, and stays registered until its timer ends, about 100ms longer.
- Close a picker while its dialog is still opening: the copy can shift by the dialog's remaining drift. With Section 3's 5px rise that is 5px at most.

## Log
