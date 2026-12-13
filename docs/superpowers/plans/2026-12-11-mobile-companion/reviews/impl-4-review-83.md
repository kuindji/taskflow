A reproduced ACP streaming case causes quadratic log growth and prematurely evicts transcript history. Backend typechecking and 142 focused tests passed; the full backend suite could not initialize because the sandbox blocked temporary-directory creation.

Review comment:

- [P2] Keep split search results on the delta path — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2939-2940
  When an ACP search starts with a partial match and each subsequent chunk finishes one line and starts another, this branch rebuilds and persists every match seen so far instead of appending a delta. In a fake-peer replay using the real SDK log compactor, about 210 KiB of search text generated 118 MiB of records, triggered 11 compactions, and evicted the prompt from the retained transcript. Preserve partial lines without rewriting prior matches so streaming follows the [SDK checkpoint contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107-L108).
