Targeted checks reproduced an incorrect ACP option response and a diff attributed to the wrong file. Backend typechecking and 109 focused tests passed; the broader suite was blocked by the sandbox’s temporary-directory restrictions.

Full review comments:

- [P2] Match ACP option IDs before display labels — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4782-4784
  When an earlier Kimi option’s label equals a later option’s ID, `respondRequest` sends the earlier option even though the client selected the later one. A fake peer confirmed that selecting `q0_opt_1` returned `q0_opt_0`. Match the exact ID first, and fall back to a label only if it uniquely identifies an option. See the [ACP option-ID contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L16-L19).

- [P2] Ignore hunk body lines when identifying patch files — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:899-903
  When an ACP update supplies a multi-file patch but declares only some of its files in `changes`, an added line beginning with `++ ` can be mistaken for a `+++` file header. A codec check confirmed that a hunk for `doc.txt` appeared under `notes.txt` because the added line read `++ notes.txt`. Stop collecting file headers at the first hunk so unmatched sections remain in the aggregate patch instead of appearing on the wrong [file-change card](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L86).
