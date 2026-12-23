# Section 3: app UI (`packages/mobile/src`)

- `lib/sidebar-model.ts`
  - `WorkspaceModel.kind` gains `"master"`, and `projectId` becomes `string | null`.
  - New `buildMasterWorkspace(state)` (null when `masterSessions` is null), using `buildPills`. Constants for the id `"master"` and the title "Master Workspace".
  - `findWorkspace` and `workspaceOfSession` take the master workspace as a required argument, so no caller can forget it. `workspaceOwner` returns `MobileSessionOwner`.
- `lib/workspace-selection.ts`: `prune` takes master too, else selecting it would be undone at the next update.
- `lib/session-lookup.ts`: `findSessionContext(source, sessionId)`, where `source` has `projects`, `tasks` and `masterSessions`. Five callers.
- `lib/alert-detector.ts` and `alerts/AlertProvider.tsx`: index master sessions, with `masterSessions` in the index's cache key, and re-check waiting alerts when it changes.
- `navigation/HomeSplit.tsx`: build master, pass it to the sidebar (not in the archived list), to prune, find and alert targets. Revealing master leaves the archived-projects view and unfolds no project.
- `sidebar/SidebarScreen.tsx`: master is the first row. "No projects yet" depends on projects, not on rows. Its row gets no Chats swipe. Pull to refresh doesn't reload archived tasks for master.
- `sidebar/TaskCard.tsx` draws the row: for `kind: "master"` it uses the project indent and weight, with the `monitor` icon in the chevron column. No new row component, because it already draws title, pills and the expanded body.
- `workspace/WorkspacePane.tsx`, `navigation/RootNavigator.tsx`: the Chats button and panel only where `closedChatOwner` isn't null.
- `session/close-session.ts`: a required `restorable` option picks the text. Three callers.
- `session/NewSessionSheet.tsx`: the `monitor` icon in the workspace banner for master.

Tests: sidebar model, selection (prune keeps master), lookup, alert text and late owner, close text, and `WorkspacePane` without Chats for master.
