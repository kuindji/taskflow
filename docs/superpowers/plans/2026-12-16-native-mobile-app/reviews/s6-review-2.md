Approval details can remain hidden, a failed initial subscription can leave the chat stuck on Starting, and switching tabs can allow duplicate sends. Mobile typechecking and 222 focused tests passed; simulator behavior was not verified.

Full review comments:

- [P2] Make clipped approval details expandable — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/ApprovalCard.tsx:95-103
  `detailMayClip` estimates wrapping from character count, but the card clips text at four rendered lines. On an iPhone with larger text enabled, a `Files:` heading and three short paths can exceed four rendered lines even though the estimate returns four. The user can still grant access without being able to inspect the last path. Detect clipping from the rendered layout or offer expansion whenever the details are clipped. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:219-221`.

- [P2] Show a retry when the first session subscription fails — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/session-view.ts:21-25
  If the first subscription to a session with no turns times out, the store sets `connectionState` to `error` but leaves `snapshotMeta.state` at `initializing`. I reproduced that state with a rejected subscription: the view still returns `starting`, which hides the error and gives the user no retry while the socket remains connected. Route this failure to an error state that can retry the subscription. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:230-232`.

- [P2] Keep Send disabled across session tab switches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:54-59
  If an iPad user sends a message, switches tabs, and returns before the RPC resolves, the composer remounts with `sending` reset but the original draft still present. The user can send the same draft again, and the Codex driver will queue the second copy while the first turn is starting. Track the in-flight send by session key so remounting does not re-enable Send prematurely. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:233-235`.

- [P2] Preserve plan feedback when the row unmounts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/PlanCard.tsx:32-33
  Plan feedback lives in the virtualized row. If the user writes revision notes, scrolls back far enough to consult earlier context, and returns after the list has reused the row's container, the notes are gone. Tapping Keep planning then sends a denial without those instructions. Reuse the session-scoped denial-reason store used by `ApprovalCard`, keyed by the plan approval's request ID. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:228`.

- [P3] Apply the output limit to rendered lines — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/CommandOutput.tsx:32-37
  `CommandOutput` counts only LF and CRLF, but `parseAnsi` also turns standalone carriage returns into line breaks. A command that emits 300 carriage-return progress updates therefore counts as one line for the preview but renders 301 rows immediately, bypassing the 200-line cap. Normalize line endings consistently before counting and slicing the preview. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:216-217`.
