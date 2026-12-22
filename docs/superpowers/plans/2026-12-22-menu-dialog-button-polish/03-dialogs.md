# Section 3: dialogs

## Task 1: dialog primitives

**Files:** modify `overlay-styles.ts`, `dialog.tsx`, `alert-dialog.tsx` in `packages/ui/src/components/ui/`; create `dialog.test.tsx` there.

**Produces** in `overlay-styles.ts`:

| Name | Classes it must carry |
|---|---|
| `dialogBackdrop` | `fixed inset-0 z-50 bg-black/30 dark:bg-black/37`, fade in 160ms |
| `dialogSurface` | `bg-card text-card-foreground border-foreground/11 dialog-shadow rounded-[10px] border p-4 gap-3 outline-none`, open: `fade-in-0`, 5px `slide-in-from-bottom` behind `motion-safe:`, `duration-180 ease-quiet` |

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

## Task 3: dialogs that blank out as they close

A closing dialog renders once more before it goes, so one that takes its text from cleared state fades out empty. Two do: the notification details in `NotificationPopover.tsx:167` and `DialogHost.tsx`, whose store resets its title and labels on dismiss.

Dialogs rendered only while their data exists (`TrustHostKeyDialog`, `FlowInputDialog`, `MoveFileDialog`) are fine: they are removed with their content. Leave their keys and mounting alone. The host-key dialog's `key={machine.id}` is a safety matter: it stops one machine's fingerprint being shown for another.

- [ ] Create `packages/ui/src/hooks/useLastValue.ts`: `useLastValue<T>(value: T | null): T | null` returns the current value, or the last non-null one. Use it in both hosts for display only. Resolving, dismissing and the buttons' handlers keep using the live state.
- [ ] Tests, with an animation name stubbed: after dismissing, the ghost still shows the original title and text, for a notification, an alert and a confirm. A second confirm raised straight after shows its own text.
- [ ] Forms that clear their fields in the close handler blank out the same way: `NewTaskDialog.tsx:189` and `ConnectBackendDialog.tsx:33`. Move the reset into a `useEffect` that runs when `open` turns false. Radix has unmounted the content by then, so the copy has the typed values, and the state is still cleared straight after. Test both: the ghost's fields hold the typed text, and reopening shows empty ones.
- [ ] Go through the other dialogs for both patterns: open one, type into it, close it, compare the ghost's text and field values with the open state.
- [ ] Commit: `fix(ui): keep dialog text while it fades out`
