# Section 3: Remove Native Menus & Full Cleanup

## Objective

Switch all 8 UI dropdown and context menus unconditionally to custom Radix menus, fix keyboard accessibility and cleanup bugs found during review, delete dead native-menu utilities and Electron IPC handlers, update tests, and run full verification.

## Files to Edit / Delete

### UI menu call sites (remove `supportsNativeMenus()` branches)
1. `packages/ui/src/components/workspace/AgentDropdownMenu.tsx`
   - Remove `nativeMenus`, `openNativeRunMenu`, `openNativeMoreMenu`, `native-menu` & `buildNativeRunMenuItems` imports.
   - Always render custom `<DropdownMenu>` for Run and More options.
   - Pass `backendId` and `projectId` (omitting `projectId` in Master Workspace) into both `runMenuData` and `"More options"` `AgentOptionsSubItem` rows.
   - Standardize item handlers to `onSelect`, remove redundant `mr-2` on icons.
2. `packages/ui/src/components/workspace/TaskHeader.tsx`
   - Remove `nativeMenus`, `openTaskActions`, `openProjectActions`, `native-menu` imports.
   - Always render custom `<DropdownMenu>` for Task actions and Project actions.
3. `packages/ui/src/components/sidebar/MachinesMenu.tsx`
   - Remove `supportsNativeMenus`, `openNativeMenu`, `native-menu` imports, and stale native-menu comments.
   - Always render custom `<DropdownMenu>`.
4. `packages/ui/src/components/flows/FlowActionList.tsx`
   - Remove `nativeMenus`, `native-menu` imports; always render custom `<DropdownMenu>` with `onSelect`.
5. `packages/ui/src/components/schedules/ScheduleManagementDialog.tsx`
   - Remove `nativeMenus`, `native-menu` imports; always render custom `<DropdownMenu>` with `onSelect`, `variant="destructive"` + delete icon on Delete.
   - Replace the single wrapping `<button>` (which illegally nested `<Switch>` and the Actions `<button>`) with a container `<div>` holding separate sibling controls:
     1. A native `<button type="button" onClick={() => selectItem(s.id)}>` for the schedule title/details (native `Enter` and `Space` selection).
     2. A sibling toolbar `<div>` containing the `<Switch>` and the Actions `<DropdownMenuTrigger asChild><button type="button">` — each independently keyboard-activatable without changing the selected schedule as a side effect.
6. `packages/ui/src/components/sidebar/TaskCard.tsx`
   - Remove `nativeMenus`, `handleNativeContextMenu`, `buildNativeRunMenuItems`, `native-menu` imports.
   - Always render custom `<ContextMenu onOpenChange={setContextMenuOpen}>`.
   - Pass `enabled: contextMenuOpen` to `useRunMenu`, and render the `Run` submenu when `runMenu.hasItems || runMenu.data.loading`.
7. `packages/ui/src/components/sidebar/ProjectGroup.tsx`
   - Remove `nativeMenus`, `handleNativeContextMenu`, `buildNativeRunMenuItems`, `native-menu` imports.
   - Always render custom `<ContextMenu onOpenChange={setContextMenuOpen}>`.
   - Pass `enabled: contextMenuOpen` to `useRunMenu`, and render the `Run` submenu when `runMenu.hasItems || runMenu.data.loading`.
8. `packages/ui/src/components/panels/FileContextMenu.tsx`
   - Remove `nativeMenus`, `handleNativeContextMenu`, `native-menu` imports.
   - Always render custom `<ContextMenu onOpenChange={handleOpenChange}>`.
   - Clear `contextMenuPath` on unmount if `useFileStore.getState().contextMenuPath === filePath` so a file watcher refresh removing the row while open never leaves a stale highlight.

### Dead native-menu plumbing cleanup
9. Delete `packages/ui/src/lib/native-menu.ts`.
10. `packages/ui/src/lib/run-menu.ts`: remove `buildNativeRunMenuItems` and `native-menu` imports.
11. `packages/ui/src/hooks/useRunMenu.ts`: remove `loadData` and `NATIVE_MENU_FETCH_TIMEOUT_MS`.
12. `packages/ui/src/env.d.ts`: remove `showNativeMenu` and `NativeMenuItem`/`NativeMenuPosition` imports.
13. `electron/src/preload.ts`: remove `showNativeMenu` and `NativeMenuItem`/`NativeMenuPosition` interfaces.
14. `electron/src/ipc-handlers.ts`: remove `show-native-menu` IPC handler, `buildNativeMenuTemplate`, `NativeMenuItem`, `NativeMenuPosition`, and unused `Menu` import.

### Tests to update
15. `packages/ui/src/lib/run-menu.test.ts`: test `offersFlows`, `canRunAction`, `hasRunMenuItems`, `resolveActionLaunch` directly.
16. `packages/ui/src/hooks/useRunMenu.routing.test.tsx`: replace native `loadData` test with lazy-fetch-on-open (`enabled` false -> true, including delayed replies and stale gating on reopen) and `onRunAction` override routing tests.
17. `packages/ui/src/components/schedules/ScheduleManagementDialog.test.tsx`: test opening the custom Radix `DropdownMenu` and selecting `"Run now"`, plus keyboard activation of row selection, switch, and actions without side-effecting selection.

## Verification

1. `rg -n "showNativeMenu|supportsNativeMenus|native-menu|buildNativeRunMenuItems|show-native-menu|NativeMenuItem|NativeMenuPosition|buildNativeMenuTemplate" packages/ electron/` returns 0 matches.
2. `bun run typecheck` passes with 0 errors across all workspaces.
3. `bun run lint` passes with 0 warnings and 0 errors.
4. `bun run format:check` passes after `bun fmt <changed files>`.
5. `bun test` passes across the repo.
6. `bun run build` succeeds (`backend`, `ui`, `electron`).
7. Codex (`gpt-6.2-sol`) reviews the final diff.
