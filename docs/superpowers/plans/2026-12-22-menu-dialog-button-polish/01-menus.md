# Section 1: menus and other floating surfaces

Run each test file on its own (`bun test <file>`), because `mock.module` leaks between files.

## Task 1: closing overlays still cover the browser

**Files:** modify `packages/ui/src/lib/overlay-registry.ts:29-33`; test `packages/ui/src/lib/overlay-registry.test.ts`.

`overlayRects()` skips `data-state="closed"` elements, so the browser view returns over a fading menu. Radix elements unregister when they unmount, so the filter isn't needed.

- [ ] Add this test and see it fail on the first `expect`:

```ts
test("a closing overlay counts until it unregisters", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const unregister = registerOverlay(el);
    cleanups.push(unregister);
    el.dataset.state = "closed";
    expect(overlayRects()).toHaveLength(1);
    unregister();
    expect(overlayRects()).toHaveLength(0);
});
```

- [ ] Remove only the `data-state` condition. Keep the `hidden` one.
- [ ] Check the two consumers still behave: `HostedBrowserPane.tsx` and `stores/sdk-session-visits.ts` both re-run when an overlay unregisters. Run their tests.
- [ ] Commit: `fix(ui): keep the browser frozen until a closing overlay is gone`

## Task 2: shared styles, applied to every floating surface

**Files:** create `packages/ui/src/components/ui/overlay-styles.ts`; modify `packages/ui/src/styles/global.css`, and in `components/ui/`: `context-menu.tsx`, `dropdown-menu.tsx`, `select.tsx` (list and items only), `popover.tsx`, `tooltip.tsx`, `button.tsx` (`InlineTooltip` only).

**Produces** (string constants, used by Section 3 too where noted):

| Name | Classes it must carry |
|---|---|
| `floatingSurface` | `bg-card text-card-foreground border-foreground/11 overlay-shadow z-50 rounded-lg border`, plus `data-[state=closed]:pointer-events-none` |
| `floatingMotion` | open: `animate-in fade-in-0 duration-130 ease-quiet` with a 3px `slide-in-from-*` per `data-side`; closed: `animate-out fade-out-0 duration-90` |
| `submenuMotion` | same, with `duration-110` on open |
| `menuItem` | `text-xs`, 5px 8px padding, `gap-2 rounded-[5px]`, `focus:bg-foreground/8`, icons 13px in `ansi-comment` turning `foreground` on focus, the existing disabled and inset rules, and the destructive variant (`text-ansi-red`, focus `bg-ansi-red/14`, icons the same red) |
| `menuSeparator` | `bg-foreground/11 mx-2 my-1 h-px` |
| `tooltipSurface` | today's tooltip colours and padding with `text-[11px]`, `animate-in fade-in-0 duration-130`, no zoom or slide |

- [ ] In `global.css` add to `@theme inline`: `--ease-quiet: cubic-bezier(0.2, 0, 0, 1)`. Add `@utility overlay-shadow` and `@utility dialog-shadow` next to `panel-shadow`, built the same way:
  - `overlay-shadow`: `0 1px 2px rgb(0 0 0 / 0.2), 0 10px 28px -8px rgb(0 0 0 / 0.55)`
  - `dialog-shadow`: `0 2px 4px rgb(0 0 0 / 0.2), 0 24px 48px -12px rgb(0 0 0 / 0.6)`
  - Under `:root[data-theme="light"]` both use 40% of those alphas.
- [ ] Reduce Motion: put the slide classes behind `motion-safe:`. The fade stays.
- [ ] Use the constants in all six files and delete the class strings they replace. Notes:
  - Every row type uses `menuItem`: item, checkbox, radio, sub trigger, select item. Checkbox and radio rows keep their left indicator space.
  - An open sub trigger keeps `bg-foreground/8` while the pointer is in its submenu.
  - The chevron zone inside a clickable sub trigger keeps its own hover, at `bg-foreground/10`.
  - Labels: `text-xs text-ansi-comment`. Shortcuts: `text-[11px] text-ansi-comment`, no wide tracking.
  - Menus and the select list keep `p-1`, min width, max height and scrolling as today. Popover keeps `p-4`.
  - Select moves from `bg-popover` to the shared surface.
- [ ] Build the CSS (`bun run --cwd packages/ui build`) and confirm in the output that `duration-130`, `ease-quiet`, the 3px slide and `border-foreground/11` were generated. Delete the build output if git doesn't ignore it.
- [ ] Run `menu-primitives.test.tsx`, the type check and lint. Commit: `feat(ui): one quiet style for menus, selects, popovers and tooltips (TSK-54)`

## Task 3: correct behaviour while a menu fades out

**Files:** modify `context-menu.tsx`, `dropdown-menu.tsx`, `menu-shared.ts`; test `menu-primitives.test.tsx`.

happy-dom reports no animations, so Radix unmounts at once and today's tests can't see a fade. Radix `Presence` reads `getComputedStyle(el).animationName` and waits for `animationend`. Check how the installed `@radix-ui/react-presence` does this before writing the helper.

- [ ] Add test helpers in the test file: `withExitAnimations()` stubs `getComputedStyle` so elements with `data-state="closed"` report `animationName: "exit"` and others `"enter"`, and restores it in `afterEach`; `finishExit(el)` dispatches the matching `animationend`.
- [ ] Add these failing tests, each with `withExitAnimations()`:
  1. `"right-clicking the same row during the fade reopens at the new point with focus inside"`: open at (10, 10), close with Escape, right-click at (50, 60) before `finishExit`. Expect one element with `data-state="open"`, the anchor span at left 50 and top 60, and `document.activeElement` inside the open content.
  2. `"right-clicking another row during the fade opens that row's menu"`: afterwards, finish A's exit. Expect B open and focus still inside B.
  3. `"a dropdown leaves focus alone when its item moved it"`: `onSelect` focuses an outside input. After `finishExit`, expect that input to have focus.
  4. `"a dropdown returns focus to its trigger when nothing else took it"`: Escape, then `finishExit`. Expect focus on the trigger.
  5. `"a closing menu row does not run again"`: select an item, then click it again before `finishExit`. Expect `onSelect` called once. happy-dom ignores `pointer-events`, so if the class alone can't be proven here, assert `data-[state=closed]:pointer-events-none` is on the content and cover the click in Section 4.
- [ ] Reopening: `ContextMenu` counts opens in state, increments in `openAt`, passes the number through `ContextMenuStateContext`, and `ContextMenuContent` uses it as the `key` of `DropdownMenuPrimitive.Content`. A reopened menu is then a fresh mount with normal focus handling.
- [ ] Focus: move the "has anything else taken focus" check out of `getRestoreTarget` into `menu-shared.ts` as `isFocusUnclaimed(content: HTMLElement | null): boolean`. Use it in both files. `DropdownMenuContent` gets an `onCloseAutoFocus` that calls the caller's handler first, then calls `preventDefault()` when focus is claimed.
- [ ] All menu tests pass, old and new. Commit: `fix(ui): keep focus and reopening right while menus fade out`

## Task 4: the two chat menus

**Files:** modify `packages/session-ui/src/media/MediaActions.tsx` (`ITEM_CLASS` and the content), `packages/session-ui/src/components/SdkPendingApprovalCard.tsx:205-216`.

`session-ui` can't import from `ui`, so write the same values in place. Tailwind in `ui` scans `session-ui`, so `overlay-shadow` and `ease-quiet` work there.

- [ ] Give both the look and motion of `floatingSurface`, `floatingMotion` and `menuItem`. Keep the media menu's `z-[60]` and `min-w-[180px]`. Keep the approval rows' `min-h-[44px]`: they are touch targets.
- [ ] Run `MediaActions.test.tsx` and `SdkPendingApprovalCard.test.tsx`. Commit: `feat(session-ui): match the quiet menu style`
