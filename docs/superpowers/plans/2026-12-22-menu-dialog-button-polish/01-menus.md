# Section 1: menus and other floating surfaces

Run each test file on its own (`bun test <file>`), because `mock.module` leaks between files.

## Task 1: the fading copy

**Files:** create `packages/ui/src/lib/exit-ghost.ts` and `exit-ghost.test.ts`; modify `packages/ui/src/lib/overlay-registry.ts` (`useOverlayRef`), `styles/global.css`.

**Produces:** `leaveExitGhost(el: HTMLElement, rect: DOMRect, marker: Comment): HTMLElement | null`. It returns the copy, or null when there is nothing to animate. `useOverlayRef` calls it, so every surface using that hook gets it: menus, submenus, select, popover, dialogs and backdrops.

Verified on 2026-12-22 with the installed React and Radix: when a surface closes, its ref cleanup runs while the element is still connected, and in the microtask after it the element is detached with its content intact. Cleanup can run **twice** for one close, and also runs without a close whenever the ref changes identity on a re-render.

- [ ] `useOverlayRef` cleanup, synchronously:
  - Record `getBoundingClientRect()` and the scroll offsets of the element itself and its scrolled descendants. Menus are their own scroll container.
  - Put a marker comment in `document.body`, right after the body-level ancestor of the element. The copy goes there, so it stays above what it covered and below anything that opened in its place, such as the confirmation behind Delete.
  - Keep the element registered. While its cleanup is pending, `overlayRects()` reports the recorded rectangle for it.
- [ ] Then in `queueMicrotask`:
  - element connected again: a re-render, not a close. Remove the marker, keep exactly one registration, leave no copy.
  - otherwise leave one copy per element, however many cleanups ran. Register the copy, then unregister the element, notifying subscribers only once both are done.
- [ ] `overlayRects()` stops skipping `data-state="closed"`. Radix sets that a moment before it unmounts and may re-attach the ref then, and the skip would report a gap.
- [ ] `leaveExitGhost(el, rect, marker)`: `cloneNode(true)`, then on the copy: `inert`, `aria-hidden="true"`, `data-exit-ghost`, no `data-state` on the root, `iframe`, `webview`, `video` and `audio` emptied of their source. Rename every `id` in the copy and the references to it inside the copy (`url(#…)`, `href`, `aria-*`, `for`): removing them would break the icons' clip paths, and keeping them would let a new dialog take its label from the old one. Fix it at `rect` with inline `position: fixed`, left, top, width, height, `margin: 0`, `max-height: none`, `transform: none`, `translate: none`. Replace the marker with it and restore scroll offsets.
- [ ] CSS in `global.css`: `[data-exit-ghost]` gets `pointer-events: none` and a 90ms ease-out fade to 0 that holds its end state, with `!important` on the animation so the copy's own opening classes don't run. Descendants of a ghost don't animate.
- [ ] Remove the ghost on its own `animationend` or `animationcancel`, and in any case 100ms after its computed animation duration is up (a hidden window may never fire them). If its computed `animation-name` is `none`, as in happy-dom, remove it at once and return null. Unregister it when removed.
- [ ] Tests (stub `getComputedStyle` to report an animation name where a ghost is expected):
  - closing a `ContextMenu` leaves one inert ghost with the row text, and `finish` removes it
  - re-rendering an open menu with a new inline `ref` leaves no ghost, and the overlay is still registered once
  - during a close and until the ghost is gone, `overlayRects()` is never empty, checked from a `subscribeOverlays` callback too. No SDK visit is sent in that time.
  - right-clicking the same row while its ghost fades opens a menu at the new point, and focus is still inside it after timers have run
  - selecting an item in a default dropdown and focusing an outside input right after the close: the input still has focus after timers have run
  - closing one alert dialog and opening another during the fade: the new one's `aria-labelledby` and `aria-describedby` resolve to its own elements
  - a menu whose item opens a dialog: the menu's ghost comes before the dialog in the document
  - a scrolled menu keeps its scroll offset in the ghost
  - a dialog rendered as `{value && <Dialog open>}` leaves a ghost with its text
  - without an animation name, nothing is left in the document
- [ ] Focus after closing. Radix calls `onCloseAutoFocus` from a timer, which is already a race today:
  - `context-menu.tsx`: count opens in `openAt`. A callback from an earlier opening must return before it reads or resets the shared focus refs, still preventing the default.
  - `dropdown-menu.tsx`: add `onCloseAutoFocus`: call the caller's handler, then `preventDefault()` if focus has already moved to something other than the body or the closed menu.
- [ ] Remove the `data-[state=closed]:*` animation classes from `dialog.tsx`, `alert-dialog.tsx`, `select.tsx` and `popover.tsx`, so Radix unmounts them at once and the ghost takes over.
- [ ] `overlay-registry.test.ts`, `sdk-session-visits.test.ts`, `HostedBrowserPane.test.tsx` and `menu-primitives.test.tsx` pass unchanged. Commit: `feat(ui): fade closed overlays with an inert copy`

## Task 2: readable colours from the active theme

**Files:** create `packages/ui/src/lib/theme-colors.ts` and `theme-colors.test.ts`; modify `hooks/useTheme.ts`, `styles/global.css`.

**Produces:** `deriveUiColors(css: CssVariables): { "--destructive-text": string; "--accent-button-foreground": string }`, using `ensureContrast` and `mixColors` from `@taskflow/shared` with a 4.5 floor and 20 steps.

Imported themes can override any variable with any CSS colour, and `mixColors` throws on ones it can't parse, such as `hsl(...)`. Check every input with `parseCssColor` first. If one can't be parsed, return the theme's own `--destructive` or `--accent-foreground` for that colour. This runs in the root effect, so it must never throw.

- `--destructive-text`: start from `--ansi-red`, move toward `--foreground`. Surfaces: `--card`, `--background`, and `--destructive` mixed at 10% and 14% into each.
- `--accent-button-foreground`: start from `--accent-foreground`, move toward `#000000`. Surfaces: `--accent`, and `--accent` with 10% `--foreground` mixed in (the hover).

- [ ] Test over every entry of `bundledThemes`: both colours reach 4.5 on all their surfaces, and Baby Sleep and Journal Light keep their own `--accent-foreground`. Also: foreground on `foreground/8` and `/13` over card and background reaches 4.5.
- [ ] Test an override of `--accent: hsl(210 60% 50%)` and of `--card: oklch(0.2 0 0)`: no throw, plain fallbacks.
- [ ] `useTheme` sets both on the root next to the theme's own variables. `global.css` maps them in `@theme inline` as `--color-destructive-text` and `--color-accent-button-foreground`, with plain fallbacks in `:root`.
- [ ] Commit: `feat(ui): derive readable delete and main-button text`

## Task 3: shared styles, applied to every floating surface

**Files:** create `packages/ui/src/components/ui/overlay-styles.ts`; modify `packages/ui/src/styles/global.css`, and in `components/ui/`: `context-menu.tsx`, `dropdown-menu.tsx`, `select.tsx` (list and items only), `popover.tsx`, `tooltip.tsx`, `button.tsx` (`InlineTooltip` only).

**Produces** (string constants, used by Section 3 too where noted):

| Name | Classes it must carry |
|---|---|
| `floatingSurface` | `bg-card text-card-foreground border-foreground/11 overlay-shadow z-50 rounded-lg border` |
| `floatingMotion` | open: `animate-in fade-in-0 duration-130 ease-quiet` with a 3px `slide-in-from-*` per `data-side` |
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
  - Select moves from `bg-popover` to the shared surface. Its default item-aligned position has no `data-side`, so it opens with a fade only. Accepted in the spec: add no workaround.
  - Tooltips fade in and close at once. Accepted in the spec.
- [ ] Hints inside rows use `group-focus:text-accent-foreground/75`, unreadable on the new highlight. Make them `text-ansi-comment group-focus:text-foreground` everywhere: `MachinesMenu`, `RunMenuItems`, `AgentDropdownMenu`, `AgentOptionsSubItem`.
- [ ] Hand-made rows inside popovers follow `menuItem`'s text size, padding, radius and highlight instead of `hover:bg-accent`: the font and model pickers and `ModelDefaultOption` in `components/settings/`, and `LinkedProjectsSection.tsx:231`. Keep how they mark the selected row, in `foreground/8` if it was accent-filled.
- [ ] Build the CSS (`bun run --cwd packages/ui build`) and confirm in the output that `duration-130`, `ease-quiet`, the 3px slide and `border-foreground/11` were generated. Delete the build output if git doesn't ignore it.
- [ ] Run `menu-primitives.test.tsx`, the type check and lint. Commit: `feat(ui): one quiet style for menus, selects, popovers and tooltips (TSK-54)`

## Task 4: the two chat menus

**Files:** modify `packages/session-ui/src/media/MediaActions.tsx` (`ITEM_CLASS` and the content), `packages/session-ui/src/components/SdkPendingApprovalCard.tsx:205-216`.

`session-ui` can't import from `ui`, so write the same values in place. Tailwind in `ui` scans `session-ui`, so `overlay-shadow` and `ease-quiet` work there.

- [ ] Give both the look and opening motion of `floatingSurface`, `floatingMotion` and `menuItem`. They close at once, as today: add no closing animation, because these menus have no guard against a second Enter while fading. Keep the media menu's `z-[60]` and `min-w-[180px]`. Keep the approval rows' `min-h-[44px]`: they are touch targets.
- [ ] Run `MediaActions.test.tsx` and `SdkPendingApprovalCard.test.tsx`. Commit: `feat(session-ui): match the quiet menu style`
