Targeted checks reproduced an approval that hides a distinct target and duplicate file-change cards on completion. Backend typechecking passed, but the read-only sandbox blocked focused tests that require filesystem writes.

Full review comments:

- [P1] Keep distinct symlink targets visible in ACP approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2100-2107
  When an ACP operation names two paths that look equivalent after lexical normalization but resolve to different locations through a symlink, this deduplication hides one target without marking the approval as truncated. A read-only check against an existing workspace symlink confirmed that the preview showed one of two distinct targets and still offered `allow_once` for the whole operation. Deduplicate only targets known to resolve to the same location, so the user can [review every target](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L198).

- [P2] Reuse ACP file cards across relative and absolute paths — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:935-944
  When an ACP tool streams diffs with workspace-relative paths and later reports the same files as absolute paths in a metadata-only completion, the raw-path lookup misses the existing cards. A two-file fake-peer check produced four completed cards: two with the original hunks and two without diffs. Match equivalent paths against the workspace root so completion updates the original cards and retains their hunks.
