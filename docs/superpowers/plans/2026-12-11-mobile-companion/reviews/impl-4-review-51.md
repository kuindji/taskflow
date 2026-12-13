Review checks reproduced truncated search detail after resume, incorrect file-change labels, and two form validation defects. Backend typechecking, lint, and 221 SDK tests passed; the separate task-store suites were blocked by the sandbox's temporary-directory restriction.

Full review comments:

- [P2] Preserve complete search detail through log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:593-599
  Large ACP searches persist both the formatted match list and a companion copy of the raw output. In an in-memory check using the production retention limits, a 13.7 MiB search after 7 MiB of earlier output triggered compaction. After resume, paging the search item returned only 9.7 MiB and began mid-line, even though the complete result would fit in the 24 MiB retained log. Store equivalent output once so compaction preserves the [search-detail contract](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L361).

- [P2] Match patch operations by resolved path when the workspace is known — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1122-1132
  When a patch deletes `index.ts` and edits `../shared/index.ts`, but ACP reports the diff paths as absolute, the sibling file falls through to suffix matching and inherits the workspace file's `delete` operation. I reproduced both files being shown as deleted. Resolve relative patch headers against `workspaceRoot` and reserve suffix matching for calls without a known root, as specified by the [patch attribution rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L389).

- [P3] Reject unknown options in ACP multi-select answers — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-elicitation.ts:333-342
  If a client submits a mix of valid and unknown choices, the validator drops the unknown choices and accepts the rest. With an enum of `json` and `csv`, I verified that submitting `json` and `yaml` settles the request with only `json`. Reject the whole submission and leave the form open for correction, consistent with the [form validation rule](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L76).

- [P3] Count Unicode characters in ACP form length checks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-elicitation.ts:297-298
  JSON Schema measures `minLength` and `maxLength` in Unicode code points, but `str.length` counts UTF-16 code units. A valid single-character answer such as `🚀` is rejected by `maxLength: 1`, while the same answer incorrectly satisfies `minLength: 2`. Count code points so the [form length constraints](docs/superpowers/plans/2026-12-11-mobile-companion/reviews/impl-4-triage.md#L66) work for non-BMP characters.
