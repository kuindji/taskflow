Changes required: targeted checks reproduced incorrect permission responses, excessive approval-history writes, and a lost per-file diff. The backend typecheck and 107 focused tests passed; the broader SDK suite was blocked by the sandbox's temporary-directory restrictions.

Full review comments:

- [P2] Preserve ACP permission option IDs verbatim — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2134-2138
  `asNonEmptyString` trims `optionId` before it is stored. If an ACP peer supplies an ID with leading or trailing whitespace, Taskflow sends a different ID back. A codec check confirmed that two distinct IDs can collapse to the same value, making approval and denial send identical responses. Validate the ID without rewriting it, as required by the [ACP plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L16).

- [P2] Coalesce approval refreshes during bulk diff streams — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2827-2827
  When an ACP edit streams file targets while its approval is pending, each chunk can reopen the request with the entire accumulated path list. A fake peer streaming 2,000 file diffs produced 2,001 approval-open events totaling about 98 MiB before WebSocket budgeting. These events are persisted, so one approval can evict unrelated history from the [32 MiB transcript](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L108). Coalesce the refreshes while still rejecting approvals for stale scopes.

- [P2] Reuse the aggregate patch card ID on completion — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1095-1099
  If a tool starts with a per-file diff, streams a separate pathless aggregate patch, and then completes with only that aggregate patch in `tool_call_update.content`, this branch writes it under the base tool ID. A fake peer reproduced the resulting transcript: the existing aggregate card was settled, the same patch appeared a second time, and the original per-file card was overwritten. Reuse the existing aggregate card ID when the update leaves just one diff entry.
