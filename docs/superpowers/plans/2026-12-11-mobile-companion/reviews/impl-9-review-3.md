Interrupted SDK sessions do not expose saved history, and Open Diff can skip a valid change or show the staged version instead of the agent's latest edit. Both package typechecks and 60 focused tests passed, but additional pane reproductions confirmed the diff-selection failures.

Full review comments:

- [P2] Show saved transcripts for interrupted SDK sessions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/workspace/SdkSessionPane.tsx:60-67
  After a backend restart, the desktop renders only the interruption banner. Users cannot read the saved conversation before deciding whether to resume, and they cannot read it at all if the session is not resumable. Load the persisted transcript through a read-only history path and render it below the banner, as required by [the desktop renderer plan](docs/superpowers/plans/2026-12-11-mobile-companion/09-desktop-sdk-renderer.md#L27). The live subscription endpoint rejects interrupted sessions.

- [P2] Wait for the focus-triggered Git status refresh — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/panes/ChangesPane.tsx:290-296
  When Changes is already open and a background Git status request is in flight, its stale reply can arrive after **Open diff** starts a refresh but before that refresh returns. The stale reply marks the focus request handled, so the fresh reply lists the file without opening its diff. A focused pane reproduction showed the file in the list but sent no diff request. Evaluate the result of the refresh started for that focus request before clearing it, so the action selects the file as required by [the desktop renderer plan](docs/superpowers/plans/2026-12-11-mobile-companion/09-desktop-sdk-renderer.md#L19-L20).

- [P2] Resolve renamed files when opening their diffs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/panes/ChangesPane.tsx:283-287
  When Codex reports a rename, its work-log card passes the source path to **Open diff**, but Git reports the destination as `absolutePath` and keeps the source in `previousPath`. Once Git recognizes the rename, the matcher finds no entry and opens Changes without a diff. Use the destination path from the SDK event or match the Git entry's previous path and request the diff using its destination.

- [P2] Open the matched staged or unstaged diff — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/panes/ChangesPane.tsx:288-289
  If Changes is open on a staged diff and the agent edits a file that also has staged changes, **Open diff** matches the unstaged entry first but leaves the old Staged toggle selected. The pane then shows the index version rather than the agent's latest edits. A focused pane reproduction confirmed the Staged toggle stayed selected; pass the matched entry's staged state to `showDiff`, as the file rows already do.
