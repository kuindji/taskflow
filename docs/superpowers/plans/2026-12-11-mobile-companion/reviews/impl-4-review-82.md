A targeted ACP replay reproduced lost search text after resume. Backend typechecking passed, but the read-only sandbox blocked tests that needed temporary files.

Review comment:

- [P2] Persist buffered search text before appending the next line — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2914-2916
  When an ACP search match spans chunks and the next chunk starts with a newline, this branch clears the mid-line flag without emitting the buffered continuation. A fake ACP peer sending `src/a.ts:1:partial`, then ` preview`, then a newline and enough results to trigger a checkpoint restored the first match as `partial`; uninterrupted completion showed `partial preview`. Flush the buffered continuation before appending the newline-starting chunk so it survives the [streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107).
