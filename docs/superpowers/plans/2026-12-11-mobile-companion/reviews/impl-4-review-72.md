ACP approvals can show the wrong working directory, and file copies can be reported as renames. Backend typechecking and lint passed; 84 focused tests passed, and the read-only sandbox blocked 33 tests that require filesystem writes.

Full review comments:

- [P2] Preserve the exact working directory in ACP shell approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:704-706
  On POSIX, `/work/project` and `/work/project ` can be different directories. `extractCwdFromObject` trims the latter, so Taskflow displays the wrong execution directory and does not refresh an open approval if a peer changes only that whitespace. Preserve the original nonblank value for display and scope comparison, as required by the [shell approval rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L439).

- [P2] Report ACP file copies without implying the source moved — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1188-1195
  When an ACP v2 peer reports a copy into a new file, the codec labels the destination `edit`; if the enclosing tool kind is `move`, the fallback relabels it `rename`, implying the source disappeared. Map the copy to a destination creation and preserve that explicit operation when applying tool-kind fallbacks, so the [file-change card](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86) reflects what happened.

- [P3] Accept OpenCode prompts that start with a root-level path — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4786-4793
  An ordinary prompt such as `/tmp contains the build artifacts; summarize them` is rejected before `session/prompt`, whereas the same prompt starting with `/tmp/build` is accepted. Route recognized path-led prose as ordinary input without enabling blocked slash commands, preserving the [OpenCode slash-command guard](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L83).
