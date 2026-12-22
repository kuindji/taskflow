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
- [ ] Visit tracking (`sdk-session-visits.ts:133`): Task 4 replaces a reopened menu's element, so the registry is empty for a moment inside one React commit, and the synchronous sweep would mark a session as seen. Run the overlay-triggered sweep in `queueMicrotask`, and skip it after the store's cleanup. Tests: unregistering one overlay and registering another in the same tick sends no visit; unregistering the last one sends it.
- [ ] Closing surfaces take no input. In `useOverlayRef`, watch the element's `data-state`: set `el.inert = true` when it becomes `closed` (blur the active element if it is inside), and `false` when it is open again. This covers every Radix surface, including keys, and wins over the inline `pointer-events: auto` Radix sets under a modal. Test both directions in `overlay-registry.test.ts`.
- [ ] Commit: `fix(ui): keep closing overlays covering and inert until they are gone`

## Task 2: readable colours from the active theme

**Files:** create `packages/ui/src/lib/theme-colors.ts` and `theme-colors.test.ts`; modify `hooks/useTheme.ts`, `styles/global.css`.

**Produces:** `deriveUiColors(css: CssVariables): { "--destructive-text": string; "--accent-button-foreground": string }`, using `ensureContrast` and `mixColors` from `@taskflow/shared` with a 4.5 floor and 20 steps.

- `--destructive-text`: start from `--ansi-red`, move toward `--foreground`. Surfaces: `--card`, `--background`, and `--destructive` mixed at 10% and 14% into each.
- `--accent-button-foreground`: start from `--accent-foreground`, move toward `#000000`. Surfaces: `--accent`, and `--accent` with 10% `--foreground` mixed in (the hover).

- [ ] Test over every entry of `bundledThemes`: both colours reach 4.5 on all their surfaces, and Baby Sleep and Journal Light keep their own `--accent-foreground`. Also: foreground on `foreground/8` and `/13` over card and background reaches 4.5.
- [ ] `useTheme` sets both on the root next to the theme's own variables. `global.css` maps them in `@theme inline` as `--color-destructive-text` and `--color-accent-button-foreground`, with plain fallbacks in `:root`.
- [ ] Commit: `feat(ui): derive readable delete and main-button text`

## Task 3: shared styles, applied to every floating surface

**Files:** create `packages/ui/src/components/ui/overlay-styles.ts`; modify `packages/ui/src/styles/global.css`, and in `components/ui/`: `context-menu.tsx`, `dropdown-menu.tsx`, `select.tsx` (list and items only), `popover.tsx`, `tooltip.tsx`, `button.tsx` (`InlineTooltip` only).

**Produces** (string constants, used by Section 3 too where noted):

| Name | Classes it must carry |
|---|---|
| `floatingSurface` | `bg-card text-card-foreground border-foreground/11 overlay-shadow z-50 rounded-lg border` |
| `floatingMotion` | open: `animate-in fade-in-0 duration-130 ease-quiet` with a 3px `slide-in-from-*` per `data-side`; closed: `animate-out fade-out-0 duration-90` |
| `submenuMotion` | same, with `duration-110` on open |
| `menuItem` | `text-xs`, 5px 8px padding, `gap-2 rounded-[5px]`, `focus:bg-foreground/8`, icons 13px in `ansi-comment` turning `foreground` on focus, the existing disabled and inset rules, and the destructive variant (`text-destructive-text`, focus `bg-destructive/14`, icons the same) |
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
  - Select moves from `bg-popover` to the shared surface. It closes at once, and its default item-aligned position has no `data-side`, so it only fades in. Both are accepted in the spec: add no workaround.
  - Tooltips fade in and close at once. Accepted in the spec.
- [ ] Hints inside rows use `group-focus:text-accent-foreground/75`, unreadable on the new highlight. Make them `text-ansi-comment group-focus:text-foreground` everywhere: `MachinesMenu`, `RunMenuItems`, `AgentDropdownMenu`, `AgentOptionsSubItem`.
- [ ] Hand-made rows inside popovers follow `menuItem`'s text size, padding, radius and highlight instead of `hover:bg-accent`: the font and model pickers and `ModelDefaultOption` in `components/settings/`, and `LinkedProjectsSection.tsx:231`. Keep how they mark the selected row, in `foreground/8` if it was accent-filled.
- [ ] Build the CSS (`bun run --cwd packages/ui build`) and confirm in the output that `duration-130`, `ease-quiet`, the 3px slide and `border-foreground/11` were generated. Delete the build output if git doesn't ignore it.
- [ ] Run `menu-primitives.test.tsx`, the type check and lint. Commit: `feat(ui): one quiet style for menus, selects, popovers and tooltips (TSK-54)`

## Task 4: correct behaviour while a menu fades out

**Files:** modify `context-menu.tsx`, `dropdown-menu.tsx`, `menu-shared.ts`; test `menu-primitives.test.tsx`.

happy-dom reports no animations, so Radix unmounts at once and today's tests can't see a fade. Radix `Presence` calls `getComputedStyle(el)` once, when the element mounts, and reads `animationName` from that object later, so the stub must return an object with a live `animationName` getter. It then waits for `animationend`.

- [ ] Add test helpers in the test file: `withExitAnimations()` stubs `getComputedStyle` so elements with `data-state="closed"` report `animationName: "exit"` and others `"enter"`, and restores it in `afterEach`; `finishExit(el)` dispatches the matching `animationend`.
- [ ] Add these failing tests, each with `withExitAnimations()`:
  1. `"right-clicking the same row during the fade reopens at the new point with focus inside"`: open at (10, 10), close with Escape, right-click at (50, 60) before `finishExit`. Expect one element with `data-state="open"`, the anchor span at left 50 and top 60, and `document.activeElement` inside the open content.
  2. `"right-clicking another row during the fade opens that row's menu"`: afterwards, finish A's exit. Expect B open and focus still inside B.
  3. `"a dropdown leaves focus alone when something else took it"`, twice. Default modal menu: select an item, then focus an outside input after the close has started, as a new terminal does. `modal={false}` menu: `onSelect` focuses the input itself. After `finishExit`, expect the input to have focus in both. (While a modal menu is still open it pulls focus back, so focusing inside its `onSelect` isn't a valid case.)
  4. `"a dropdown returns focus to its trigger when nothing else took it"`: Escape, then `finishExit`. Expect focus on the trigger.
  5. `"a closing menu row does not run again"`: select an item with Enter. Before `finishExit`, expect the content to be `inert` and focus to be outside it, then press Enter on the document's active element. Expect `onSelect` called once. Repeat with the menu inside an open modal `Dialog`. happy-dom doesn't enforce `inert` for clicks, so the real click is checked in Section 4.
- [ ] Reopening: `ContextMenu` counts opens in state, increments in `openAt`, passes the number through `ContextMenuStateContext`, and `ContextMenuContent` uses it as the `key` of `DropdownMenuPrimitive.Content`. A reopened menu is then a fresh mount with normal focus handling.
- [ ] Focus: move the "has anything else taken focus" check out of `getRestoreTarget` into `menu-shared.ts` as `isFocusUnclaimed(content: HTMLElement | null): boolean`. Use it in both files. `DropdownMenuContent` gets an `onCloseAutoFocus` that calls the caller's handler first, then calls `preventDefault()` when focus is claimed.
- [ ] All menu tests pass, old and new. Commit: `fix(ui): keep focus and reopening right while menus fade out`

## Task 5: the two chat menus

**Files:** modify `packages/session-ui/src/media/MediaActions.tsx` (`ITEM_CLASS` and the content), `packages/session-ui/src/components/SdkPendingApprovalCard.tsx:205-216`.

`session-ui` can't import from `ui`, so write the same values in place. Tailwind in `ui` scans `session-ui`, so `overlay-shadow` and `ease-quiet` work there.

- [ ] Give both the look and motion of `floatingSurface`, `floatingMotion` and `menuItem`. Keep the media menu's `z-[60]` and `min-w-[180px]`. Keep the approval rows' `min-h-[44px]`: they are touch targets.
- [ ] Run `MediaActions.test.tsx` and `SdkPendingApprovalCard.test.tsx`. Commit: `feat(session-ui): match the quiet menu style`
