Fixture-based checks reproduced an Antigravity configuration change that reports success without applying the requested effort, incomplete glob results, and misleading file diffs. Backend typechecking, lint, and 222 SDK tests passed; three integration suites could not start because the sandbox denied temporary-directory creation.

Full review comments:

- [P2] Honor Antigravity effort suffixes when setting a model — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2851-2858
  After loading an Antigravity session, the peer can advertise `gemini-4-neon-xhigh` as a model while omitting `xhigh` from the separate effort selector, as the [load fixture](packages/backend/src/services/sdk/__tests__/fixtures/acp-agents.json#L859-L874) does. A fixture-backed `setConfig` call returned success after setting only `gemini-4-neon`, leaving effort at `high`. Try the advertised combined model ID when the split setter cannot apply the requested effort, or report that the selection failed.

- [P2] Preserve paths with spaces in structured OpenCode glob results — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:427-433
  OpenCode emits glob results as one absolute path per line. The whitespace check drops valid paths whenever a filename or parent directory contains a space. A fake peer returning two files, one under `My Documents`, produced a search card reporting only one match; the missing path was visible only in a separate raw-output card. Parse paths with spaces in glob listings so the [structured results](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L292) contain every returned file.

- [P2] Render actual changes from ACP before-and-after file snapshots — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:310-321
  When OpenCode sends `oldText` and `newText` instead of a patch, `formatSingleDiffText` marks every old line as removed and every new line as added, including unchanged lines. A one-line edit in a 2,000-line file produced a 218 KB diff whose first 64 KiB did not contain the changed line. Generate change hunks from the snapshots so the diff preview shows the edit and the transcript does not store both whole-file versions.
