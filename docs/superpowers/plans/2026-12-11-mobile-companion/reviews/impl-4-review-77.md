Read-only reproductions showed that ACP search recovery can restore a match under the wrong file or lose its line number. Backend typechecking and lint passed; the focused test suite could not start because its preload requires a writable temporary directory.

Full review comments:

- [P2] Preserve the grep file header across newline-prefixed chunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2868-2876
  When streamed grep output splits immediately after a new `path:` header, the next chunk starts with a newline before `Line N:`. `formatSearchOutputDelta` clears the saved header without emitting it, so if Taskflow restarts after persisting that delta but before the final upsert, the recovered match points to the previous file. A fake ACP peer reproduced `src/b.ts:20` being restored as `src/a.ts:20`.

- [P3] Preserve line numbers on checkpointed matches without previews — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:568-569
  When a streamed search already has a numbered match with no preview, such as a blank line, the checkpoint prefix serializes it as `src/a.ts:10`. If Taskflow resumes from that upsert plus an appended delta, the parser reads `10` as preview text and drops the line number. The restored match then points only to the file. Keep an explicit preview delimiter for numbered matches, even when the preview is empty.
