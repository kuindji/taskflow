Read-only fake-peer checks reproduced lost failure diagnostics, misreported file copies, and silent loss of Plan mode on resume. The backend typecheck and ACP protocol tests passed; the full focused suite was blocked by the sandbox's restrictions on temporary-file writes.

Full review comments:

- [P2] Preserve diagnostics from failed ACP file operations — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1305-1314
  When an ACP edit, delete, or move fails and returns an explanation as text rather than a diff, this branch emits only a failed `file_change` item and drops `toolCall.outputText`. A fake OpenCode peer reproduced this with an edit that could not find the requested text: neither the transcript nor item detail included the reason. Keep the file card and emit the diagnostic as a companion `tool_call` using the [SDK output field](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L85-L89).

- [P2] Preserve explicit ACP operations when merging streamed diffs — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:853-857
  When a v2 `move` tool reports a `copy` and then streams another diff for the same path, this spread creates an object that is no longer marked explicit in `acp-protocol.ts`'s `explicitDiffOperations` WeakSet. A status-only completion then reclassifies it as `rename`. A fake peer reproduced the card changing from `create` while running to `rename` at completion, incorrectly implying the source moved. Carry the operation's provenance through the merge.

- [P2] Report when a resumed ACP session cannot restore Plan mode — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4364-4367
  When a session saved in Plan mode resumes on a v2 peer that returns `default` without a mode setter, `applyConfigSetter` returns `false` rather than throwing. Startup ignores that result and publishes `default`, overwriting the saved Plan mode without telling the user that the session is no longer in read-only planning mode. A fake peer reproduced this for Kimi and Antigravity. Check the return value and report the failed restoration before publishing the session.
