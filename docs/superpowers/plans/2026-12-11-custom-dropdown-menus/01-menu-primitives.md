# Section 1: Menu Primitives

## Objective

Upgrade `DropdownMenu` and `ContextMenu` primitives so any custom menu in the app supports:
1. Direct, root-scoped programmatic closing (`useMenuClose()`) in both `DropdownMenu` and `ContextMenu` — without dispatching synthetic `Escape` events.
2. Clickable `SubTrigger` rows (`onActivate?: () => void`) that run the default action and close the root menu on click, `Enter`, or idle `Space` (while preserving `Space` during menu typeahead and directional `ArrowRight`/`ArrowLeft` submenu opening).
3. Portaled `DropdownMenuSubContent` so multi-level submenus are not clipped by parent `overflow-y-auto`.
4. Interactive `SubContent` mode (`interactive?: boolean`) so embedded form panels (`<AgentOptionsPanel />` with Radix `<Select>`, `<Popover>` model pickers like `CodexModelSelect`/`PiModelSelect`/`OpenCodeModelSelect`/`KimiModelSelect`/`AntigravityModelSelect`, `<Input>`, `<Switch>`, `<Tooltip>`) work by both mouse and keyboard without closing the menu or trapping keyboard users on the container.
5. Instant close (no `data-[state=closed]:animate-out` fade-out on menu content/subcontent) so `overlayRects()` never drops a visible closing menu while `HostedBrowserPane` is underneath, plus `collisionPadding={8}` and scrollable `ContextMenuContent`.
6. Immediate tooltip dismissal on `pointerDown` in `Button` so tooltips do not linger over an opening dropdown.
7. Remove unused `DropdownMenuPortal` export.

## Files

- Create `packages/ui/src/components/ui/menu-shared.ts`
- Edit `packages/ui/src/components/ui/dropdown-menu.tsx`
- Edit `packages/ui/src/components/ui/context-menu.tsx`
- Edit `packages/ui/src/components/ui/button.tsx`
- Create `packages/ui/src/components/ui/menu-primitives.test.tsx`

## Detailed Design

### 1. `packages/ui/src/components/ui/menu-shared.ts`

Shared internal helpers used by `dropdown-menu.tsx`, `context-menu.tsx`, and `AgentOptionsSubItem.tsx`:

- `MenuCloseContext = React.createContext<() => void>(() => {})` and `useMenuClose(): () => void`.
- `MenuTypeaheadContext`: tracks per-menu-content typeahead state (`isTypingAhead(): boolean`, `recordKeyDown(e)`):
  - Any single printable non-space character without Ctrl/Alt/Meta starts/resets a 1000ms timer (matching Radix `MenuContentImpl`'s `1e3` timeout).
  - Navigation keys (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `Escape`, `Enter`) or `blur` clear the timer immediately.
  - While active (`isTypingAhead() === true`), `Space` is NOT treated as an activation key on clickable `SubTrigger`, letting Radix's built-in typeahead match multi-word labels (e.g. `"Build app"`).
- `EXTERNAL_MENU_POPOVER_SELECTOR = '[data-slot="select-content"], [data-slot="popover-content"], [data-slot="tooltip-content"]'`
- `isMenuExternalPopoverTarget(target: EventTarget | null): boolean`:
  Returns `true` if `target instanceof Element && target.closest(EXTERNAL_MENU_POPOVER_SELECTOR) !== null`.
- `hasOpenNestedOverlay(): boolean`:
  Returns `typeof document !== "undefined" && document.querySelector('[data-slot="select-content"][data-state="open"], [data-slot="popover-content"][data-state="open"]') !== null`.
- `getFocusableControls(container: HTMLElement): HTMLElement[]`:
  Queries enabled interactive controls (`button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])`) that are visible (`!el.hidden` and `getAttribute("aria-hidden") !== "true"`).
- `createClickableSubTriggerHandlers({ disabled, onActivate, onClick, onKeyDown, closeMenu, isTypingAhead })`:
  - `onClick`: calls `onClick?.(e)`. If `onActivate && !disabled && !e.defaultPrevented`, calls `e.preventDefault()`, `onActivate()`, `closeMenu()`.
  - `onKeyDown`: calls `onKeyDown?.(e)`. If `onActivate && !disabled && !e.defaultPrevented`:
    - On `Enter`: calls `e.preventDefault()`, `onActivate()`, `closeMenu()`.
    - On `" "` (Space): ONLY when `!isTypingAhead()`, calls `e.preventDefault()`, `onActivate()`, `closeMenu()`.
    - `ArrowRight` (LTR) / `ArrowLeft` (RTL) are untouched so keyboard users still open the submenu.
- `createInteractiveSubContentProps({ interactive, onOpenAutoFocus, onFocusOutside, onPointerDownOutside, onInteractOutside, onKeyDown })`:
  When `interactive` is `true`:
  - `onOpenAutoFocus`: calls `e.preventDefault()` and focuses the first enabled control from `getFocusableControls(e.currentTarget)` (via `requestAnimationFrame` fallback if needed, or synchronously when present) so keyboard `ArrowRight` immediately lands inside the form panel instead of on the container `div`.
  - `onKeyDown`: runs on the `SubContent` element itself (before Radix's `MenuContentImpl` handler, which skips when `e.defaultPrevented` or stopped):
    - If `hasOpenNestedOverlay()` is `true`: do NOT let `SubContent` close on `ArrowLeft` or intercept `Tab`/`Escape` (the open Select/Popover handles them).
    - If `e.key === "Tab"`: `e.preventDefault(); e.stopPropagation();` and cycle focus forward/backward (`Shift+Tab`) through `getFocusableControls(e.currentTarget)` so focus stays smoothly inside the panel.
    - If `e.key === "Escape"`: let Radix close the menu (return focus to root trigger via Radix's default root close behavior).
    - If `e.key === "ArrowLeft"`:
      - If `e.target` is an `<input>` or `<textarea>` (e.g. Pi `Tools` field) or `[role="combobox"]`, stop propagation so cursor movement works inside the field.
      - Otherwise let Radix's `SUB_CLOSE_KEYS` handle `ArrowLeft`, which closes the submenu and returns focus to the parent agent `SubTrigger`.
    - For all other keys (printable characters, `Space`, `Enter`, `ArrowUp`, `ArrowDown`, `Home`, `End`): call `e.stopPropagation()` whenever focus is inside the panel (preventing Radix Menu typeahead and roving focus from stealing keys from inputs, switches, selects, and buttons).
  - `onFocusOutside`: if `isMenuExternalPopoverTarget(e.target) || hasOpenNestedOverlay()`, calls `e.preventDefault()`.
  - `onPointerDownOutside`: if `isMenuExternalPopoverTarget(e.target)`, calls `e.preventDefault()`.
  - `onInteractOutside`: if `isMenuExternalPopoverTarget(e.target)`, calls `e.preventDefault()`.

### 2. `packages/ui/src/components/ui/dropdown-menu.tsx`

- `DropdownMenu`: supports both controlled (`open !== undefined`) and uncontrolled (`defaultOpen`) modes, providing `closeMenu = () => handleOpenChange(false)` in `MenuCloseContext`.
- `DropdownMenuContent`:
  - Provides `MenuTypeaheadContext` and tracks keydowns on content.
  - Default `collisionPadding={8}`.
  - Remove `data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95` so closing menus unmount immediately and `overlayRects()` never uncovers `HostedBrowserPane` mid-fade.
  - Guard `onPointerDownOutside` / `onInteractOutside` when `isMenuExternalPopoverTarget(e.target)`.
- `DropdownMenuSubTrigger`:
  - Add optional `onActivate?: () => void`, wired via `createClickableSubTriggerHandlers`.
  - Use `group` class and subtle open-ancestor tint (`data-[state=open]:bg-accent/15 data-[state=open]:text-foreground`, `focus:bg-accent focus:text-accent-foreground focus:[&_svg]:text-accent-foreground`) so multi-level open cascades clearly distinguish the active leaf from ancestor triggers while keeping icons and trailing metadata legible.
- `DropdownMenuSubContent`:
  - Wrap in `<DropdownMenuPrimitive.Portal>` with `useOverlayRef(ref)`.
  - Provide `MenuTypeaheadContext` (for non-interactive submenus).
  - Add optional `interactive?: boolean` and default `collisionPadding={8}`.
  - Remove `data-[state=closed]:animate-out ...` exit animation.
  - Wire `createInteractiveSubContentProps`.
- Remove unused `DropdownMenuPortal` export.

### 3. `packages/ui/src/components/ui/context-menu.tsx`

- Implement `ContextMenu` using controlled `DropdownMenuPrimitive.Root` + a fixed zero-size virtual anchor positioned at the `contextmenu` pointer coordinates `(clientX, clientY)`:
  - `ContextMenu` holds controlled `[open, setOpen]` state, `[point, setPoint]`, and `triggerRef` (for restoring focus when dismissed if desired).
  - `closeMenu = () => handleOpenChange(false)` is provided via `MenuCloseContext` — 100% root-scoped, never dispatches synthetic `Escape`, never closes a nested `Popover`, `Select`, or `Dialog`.
  - `ContextMenuTrigger` wraps its child (`asChild` via `Slot.Root` or `<span>`) with `data-state={open ? "open" : "closed"}`, `onContextMenu={(e) => { if (disabled) return; e.preventDefault(); openAt(e.clientX, e.clientY); }}`, and renders the non-tabbable zero-size `<DropdownMenuPrimitive.Trigger asChild>` anchor at `(point.x, point.y)`.
  - `ContextMenuContent` renders `<DropdownMenuPrimitive.Portal><DropdownMenuPrimitive.Content>` with `useOverlayRef(ref)`, `side="bottom" align="start" sideOffset={0} collisionPadding={8}`, `max-h-(--radix-dropdown-menu-content-available-height) overflow-x-hidden overflow-y-auto`, no exit animation, `onCloseAutoFocus={(e) => e.preventDefault()}` (so focus never lands on the zero-size anchor), and guards `onPointerDownOutside` / `onInteractOutside` for `isMenuExternalPopoverTarget`.
  - `ContextMenuSub`, `ContextMenuSubTrigger` (with `onActivate`), `ContextMenuSubContent` (portaled, with `interactive`), `ContextMenuItem`, `ContextMenuSeparator`, `ContextMenuLabel` share the exact same styling and helpers as `DropdownMenu`.

### 4. `packages/ui/src/components/ui/button.tsx`

- Separate `onPointerDown` alongside `onClick` in `Button` and call `setTooltipOpen(false)` when `tooltip` is present so pressing a `DropdownMenuTrigger` button immediately hides its tooltip.

## Verification

Write `packages/ui/src/components/ui/menu-primitives.test.tsx`:
- Clickable `DropdownMenuSubTrigger` and `ContextMenuSubTrigger`:
  - Pointer click runs `onActivate` and closes the root menu.
  - `Enter` runs `onActivate` and closes the root menu.
  - Idle `Space` runs `onActivate` and closes the root menu.
  - Typing a letter then `Space` during typeahead does NOT trigger `onActivate`.
  - `ArrowRight` opens the submenu without calling `onActivate`.
  - Disabled `SubTrigger` ignores click/Enter/Space.
- Controlled `ContextMenu` close path:
  - Calling `useMenuClose()` closes the `ContextMenu` root directly without dismissing an open sibling/nested `Popover` or `Dialog`.
  - Physical `Escape` still closes the menu when it is the top layer.
- Interactive `SubContent` in BOTH `DropdownMenu` and `ContextMenu`:
  - Opening via `ArrowRight` moves focus into the first enabled control inside the panel.
  - `Tab` and `Shift+Tab` cycle controls inside the panel without being blocked by Radix Menu.
  - Typing characters and pressing `ArrowLeft`/`Space` inside an `<input>` (e.g. Pi `Tools` field) edits the input without closing the submenu or triggering typeahead.
  - `ArrowLeft` on a non-input control closes the options submenu and returns focus to the parent `SubTrigger`.
  - `onFocusOutside` / `onPointerDownOutside` targeting `[data-slot="select-content"]` or `[data-slot="popover-content"]` is prevented so `Select` and `Popover` model pickers stay open.
- `DropdownMenuSubContent` renders in a portal under `document.body`.
