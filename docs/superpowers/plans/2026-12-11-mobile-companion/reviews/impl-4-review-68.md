Both findings reproduced with in-memory ACP peers. Backend typechecking passed; 84 focused tests passed, and the read-only sandbox blocked the other 30 from writing test files.

Full review comments:

- [P2] Preserve model and effort reset defaults across resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4048-4056
  A fresh ACP session records its default model and effort, but a resumed session never restores the default model and only recovers an effort default if the peer advertises a literal `default` option. With the captured OpenCode fixture, `setConfig({ model: "" })` restores the original model before resume but throws afterward. Preserve the original reset targets alongside the effective config so resuming does not remove an available reset.

- [P2] Reuse file-change cards across Windows path formats — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:835-843
  When an ACP peer streams a workspace-relative path and reports the same file as an absolute Windows path on completion, the backslash shortcut gives the two paths different card keys. Replaying the existing two-file test with Windows paths produced four completed cards instead of two, and neither absolute-path card contained its diff. Canonicalize equivalent Windows paths while preserving the guard against collapsing `..` through symlinks.
