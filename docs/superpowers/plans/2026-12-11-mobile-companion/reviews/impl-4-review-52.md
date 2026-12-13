Changes required: shell approvals can omit the execution directory, and ordinary OpenCode grep output produces incorrect structured results. Backend typechecking, lint, and all 221 focused SDK tests passed; the separate task-store suites were blocked by the sandbox's temporary-directory restriction.

Full review comments:

- [P2] Show the working directory on ACP shell approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1831-1843
  When Antigravity supplies the shell working directory as `rawInput.Cwd` without a `locations` entry, the approval card shows only the command. In a fixture-based check, `bun test` in two different directories produced identical approval details and scope keys. Users cannot tell where a relative command will run, and a directory-only update leaves the old approval valid. Include the reported working directory in both the card and its [approval scope](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L206).

- [P2] Parse OpenCode's grouped grep matches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:385-393
  OpenCode 2.0.29 groups grep output under `path:` headers followed by `Line N: …` entries. The parser treats the headers as filenames and drops the line entries from the structured result. A fake-peer check with three hits across two files produced two paths ending in `:` and no line numbers. The raw output remains available on a separate card, but the [structured search result](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L292) reports the wrong count and paths.
