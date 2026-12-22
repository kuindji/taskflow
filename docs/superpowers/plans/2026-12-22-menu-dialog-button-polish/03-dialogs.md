# Section 3: dialogs

## Task 1: dialog primitives

**Files:** modify `overlay-styles.ts`, `dialog.tsx`, `alert-dialog.tsx` in `packages/ui/src/components/ui/`; create `dialog.test.tsx` there.

**Produces** in `overlay-styles.ts`:

| Name | Classes it must carry |
|---|---|
| `dialogBackdrop` | `fixed inset-0 z-50 bg-black/30 dark:bg-black/37`, fade in 160ms, fade out 90ms |
| `dialogSurface` | `bg-card text-card-foreground border-foreground/11 dialog-shadow rounded-[10px] border p-4 gap-3 outline-none`, open: `fade-in-0`, 5px `slide-in-from-bottom` behind `motion-safe:`, `duration-180 ease-quiet`; closed: fade out 90ms |

- [ ] Write failing tests in `dialog.test.tsx`: both kinds of dialog content carry `rounded-[10px]` and no `zoom-in-95`; `AlertDialogCancel` renders `data-variant="secondary"` and `data-size="sm"`; `AlertDialogAction` renders `data-size="sm"`.
- [ ] Use the constants in both files. Positioning stays as it is in each. `AlertDialogContent` centres itself with Tailwind's `translate-*`, which writes the `translate` property, while the animation uses `transform`, so they don't clash. Check it in the browser anyway.
- [ ] Title: `text-[13px] leading-[18px] font-semibold` in both. Description: `text-xs text-ansi-comment`. Header gap `gap-1`.
- [ ] Close button: 13px icon in `ansi-comment`, hover `foreground`, aligned with the title line (`top-[17px] right-[15px]`). Focus ring stays.
- [ ] `AlertDialogAction` and `AlertDialogCancel` default to `size="sm"`, and Cancel to `variant="secondary"`. `DialogFooter`'s built-in Close button becomes `secondary` and `sm`.
- [ ] Commit: `feat(ui): quiet dialogs (TSK-54)`

## Task 2: dialog call sites

- [ ] In every `DialogFooter`, all buttons use `size="sm"`, Cancel uses `variant="secondary"`, and there is one main button. Files: every hit of `rg -l "DialogFooter" packages/ui/src --glob '*.tsx'`, except `components/ui/`, tests and the `.backup` file.
- [ ] Dialogs that build their own bottom row of buttons without `DialogFooter` follow the same rule. Find them by going through every hit of `rg -l "DialogContent"`.
- [ ] Body text in ordinary dialogs goes from `text-sm` to `text-xs`: messages, checkbox labels, errors, notes. Error text uses `text-destructive-text`. Nothing in the four framed windows (Settings, Appearance, Schedules, Flows) changes except their buttons and fields.
- [ ] The framed windows and the command palette set their own `bg-dialog-shell`, radius and padding. Confirm those still win over `dialogSurface`, and add `border-foreground/11` in place of `border-border` on the four frames.
- [ ] Type check, lint, tests next to changed files. Commit: `refactor(ui): align dialog contents with the quiet style`

## Task 3: dialogs that vanish instead of fading

Some hosts render a dialog only while its data exists, with `open` always true, so closing removes it before it can fade: `TrustHostKeyDialog` (from `MachinesMenu`), `FlowInputDialog` (from `Workspace`, `TaskCard`, `ProjectGroup`, `TaskCreationDialogHost`) and `MoveFileDialog` (from `FileExplorer`). Check the other `{x && <SomethingDialog` hosts too: `WikiPanel`, `TaskHeader`.

- [ ] Create `packages/ui/src/hooks/useDialogPayload.ts` with a test: `useDialogPayload<T>(value: T | null): { payload: T | null; openCount: number }`. `payload` is the current value, or the last one after it becomes null. `openCount` goes up each time the value goes from null to set.
- [ ] Each host renders the dialog while `payload` exists, passes `open={value !== null}`, and uses `openCount` in its `key`, so every opening starts with fresh state as today.
- [ ] `TrustHostKeyDialog` gets an `open` prop. Its host key check must not run or start while closed.
- [ ] Test on `FlowInputDialog`'s host and `TrustHostKeyDialog`: after dismissal the content is still there with `data-state="closed"` until the exit ends (reuse the exit helpers from `menu-primitives.test.tsx`, moved to a shared test file), and reopening shows empty fields.
- [ ] Commit: `fix(ui): let every dialog fade out`
