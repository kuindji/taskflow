Changes required: rapid tab switches can silently stop the SDK stream, Open Diff can target the wrong file in nested projects, and interrupted sessions hide the persisted transcript. The UI typecheck passed, and focused reproductions confirmed the subscription race and the IME interruption.

Full review comments:

- [P1] Keep SDK subscriptions alive across rapid tab switches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/workspace/SdkSessionPane.tsx:41-45
  If the user switches away from an SDK tab and back before its first subscribe reply arrives, the remounted pane creates a different transport object for the same socket. The old cleanup compares transport objects and sends an unsubscribe that removes the new subscription. A delayed-reply reproduction left the remounted view marked `ready` after the subscription was removed, so transcript and approval updates silently stopped. Reuse a transport per backend across pane remounts, or make cleanup compare the underlying connection.

- [P2] Resolve Open Diff paths from the Git working-tree root — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/workspace/SdkSessionPane.tsx:56-62
  For a project opened at `/repo/packages/app`, clicking Open Diff for `/repo/packages/app/src/a.ts` sends `src/a.ts`, but [the backend](packages/backend/src/handlers/git.ts#L83-L87) resolves that path from `/repo`. The pane therefore shows no diff, or shows the wrong file if `/repo/src/a.ts` is also changed. Use the Git status entry's root-relative path by matching its absolute path, or resolve the Git root before building the request.

- [P2] Show persisted history before an interrupted session resumes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/workspace/SdkSessionPane.tsx:67-74
  After a backend restart, this branch renders only the banner, so users cannot read the saved conversation before deciding whether to resume or close it. For a non-resumable session, they cannot read it at all. [Section 9](docs/superpowers/plans/2026-12-11-mobile-companion/09-desktop-sdk-renderer.md#L25-L28) calls for the banner above the persisted transcript. Load the transcript read-only: the existing live subscribe endpoint rejects interrupted sessions.

- [P2] Evict transcript state when an SDK session closes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/stores/session-store.ts:855-857
  Closing an SDK session unmounts its pane, but the shared store's `unsubscribe` only removes the stream listener; it retains the transcript, loaded history, and draft. Since this integration only clears that state on backend detach, a long-running desktop renderer accumulates data from every viewed session it closes. Evict the individual session on confirmed close or permanent exit, while retaining the cache when the user merely switches tabs.

- [P2] Ignore Escape while an IME composition is active — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkComposer.tsx:126-129
  While composing text with an IME during a running turn, Escape is used to dismiss the candidate list or cancel composition. The new shortcut instead prevents the default and interrupts the agent. A composer test with `isComposing: true` confirmed both effects. Apply the same composition guard already used for Enter.

- [P3] Resolve parent-relative file links against the session directory — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/workspace/SdkSessionPane.tsx:27-30
  When an agent runs from a package directory and links to `../README.md`, `resolveWithin` rejects the path and the absolute-path fallback cannot handle it, so clicking the link does nothing. The equivalent absolute link already opens. Normalize parent-relative links against the session directory before passing them to `openFileInApp`.
