# Custom Dropdown Menus (TSK-9) Implementation Plan

**Task:** TSK-9 ("Switch to custom dropdown menus")
**Goal:** Replace Electron native OS dropdown and context menus with custom Radix menus across Taskflow so a single menu row can both run the default action on click and open a submenu of other agents or launch options on hover.

**Target flow:**
`Run -> Actions -> [agent action: clickable for default run] -> [default agent + other agents, all clickable] -> [selected agent's inline options panel]`
Plus the same clickable-row + options-submenu pattern for non-favorite agents in the workspace toolbar's "More options" menu.

**Tech stack:** React 19, TypeScript, Radix UI (`radix-ui`), Tailwind CSS v4, Electron, Bun (`bun test`, `bun check`, `oxlint`).

## Sections

| # | File | Scope |
|---|---|---|
| 1 | [01-menu-primitives.md](2026-12-11-custom-dropdown-menus/01-menu-primitives.md) | Shared menu close context, controlled `DropdownMenu` and controlled `ContextMenu` (root-scoped close without synthetic Escape), clickable `SubTrigger` (`onActivate` preserving typeahead Space), portaled `DropdownMenuSubContent`, interactive `SubContent` keyboard/focus/Popover/Select handling, instant close (no exit animation over hosted browser), `Button` tooltip dismiss on `pointerDown`, unit tests |
| 2 | [02-run-menu-and-options.md](2026-12-11-custom-dropdown-menus/02-run-menu-and-options.md) | `RunActionOverride` and `resolveActionLaunch` (`run-menu.ts`), loading/stale-gating in `useRunMenu.ts`, routing `backendId`/`projectId` through both workspace toolbar paths (`Run` and `More options`) and sidebar menus, reusable `AgentOptionsSubItem`, updated `RunMenuItems.tsx` and `AgentDropdownMenu.tsx`, component tests |
| 3 | [03-remove-native-menus.md](2026-12-11-custom-dropdown-menus/03-remove-native-menus.md) | Migrate all 8 UI menu call sites off `supportsNativeMenus()`, fix `ScheduleManagementDialog` row keyboard activation with sibling controls, add `FileContextMenu` unmount highlight cleanup, remove `native-menu.ts`, `buildNativeRunMenuItems`, `useRunMenu.loadData`, and Electron `show-native-menu` IPC/preload/env types; update tests; full verification |

## Handoff

See [handoff.md](2026-12-11-custom-dropdown-menus/handoff.md) for cross-session state and verification checklist.

## Plan Review Log

- Round 1 (`gpt-6.2-sol`): 1 blocker, 5 majors, 3 minors — all verified against the codebase and folded into Sections 1–3:
  - Blocker: keyboard users could not enter the inline options panel (`onOpenAutoFocus` left focus on `SubContent` where Radix blocks `Tab`). Fixed in Section 1 by focusing the first enabled control on keyboard open, cycling `Tab`/`Shift+Tab` inside the panel, preserving input/picker arrow keys, and returning focus on `ArrowLeft`/dismissal.
  - Major 1: synthetic `Escape` on uncontrolled `ContextMenu` could dismiss a nested `Popover` (e.g. `CodexModelSelect`) or `Select` instead of the context menu root. Fixed in Section 1 by backing `ContextMenu` with controlled `DropdownMenuPrimitive.Root` + fixed virtual pointer anchor for a direct, root-scoped `closeMenu`.
  - Major 2: intercepting `Space` on clickable `SubTrigger` could launch during menu typeahead. Fixed in Section 1 by tracking the per-menu 1000ms typeahead window and letting `Space` continue typeahead while active.
  - Major 3: `AgentDropdownMenu` constructed its own `RunMenuData` and `More options` without `backendId`/`projectId`. Fixed in Section 2 by threading `backendId` and `projectId` into both toolbar paths (`primaryId` + `undefined` in Master Workspace).
  - Major 4: first right-click on script-only tasks/projects could hide `Run` until async fetch finished or show stale scripts during refresh. Fixed in Section 2 by tracking `loading` in `useRunMenu`, showing `Run` with a loading indicator while fetching, and gating stale async entries during refresh.
  - Major 5: replacing schedule row `<button>` with `div[role="button"]` loses native Enter/Space activation. Fixed in Section 3 by using separate sibling controls for row selection, switch, and actions menu.
  - Minors: drop exit animations on menu content/subcontent so `overlayRects` does not uncover `HostedBrowserPane` mid-fade; clear `FileContextMenu` highlight on unmount if still owned; expand dead-code grep (`NativeMenuItem`, `NativeMenuPosition`, `buildNativeMenuTemplate`) and remove unused `DropdownMenuPortal` export.

## Constraints

- Always use `bun` (never `npm` or `yarn`).
- No `as any`; keep types reusable and separate where appropriate.
- Do not export symbols that are unused elsewhere.
- Do not disable `oxlint` rules; fix properly.
- Do not touch macOS tray menu (`electron/src/tray-manager.ts`) or OS app menu bar (`electron/src/menu.ts`).
- Do not add `Co-Authored-By` trailers to commits.
- Keep `useOverlayRef` wired on all menu content and subcontent portals so Electron hosted browser panes freeze whenever any menu or submenu overlaps them.
