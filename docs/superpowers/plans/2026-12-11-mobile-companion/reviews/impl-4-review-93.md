Live mode changes can misreport the approval policy, and log compaction can restore search results under the wrong item type. Backend typechecking and the ACP protocol tests passed; the read-only sandbox blocked filesystem-dependent tests.

Full review comments:

- [P1] Verify native approval mode after live changes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:5586-5593
  If Kimi or Antigravity reports an autonomous native mode after a live `setConfig` asks for `default`, this check only rejects a peer that stayed in `plan`. The driver can then report Manual or workspace-scoped approvals even though the peer is still running in a mode that can skip ACP permission requests. Verify the reported native mode before accepting the change, as startup already does, to preserve the [workspace approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Keep the latest item checkpoint during log compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/task-store.ts:1824-1829
  When a streamed grep starts as a generic `tool_call` and finishes as an oversized `file_search`, compaction can trim the final upsert while keeping its replacement output deltas. If an older checkpoint already exists, this guard skips the newer upsert. I reproduced this at the production log limits: all five replacement chunks survived, but the restored item was still a generic tool call, so the structured matches were unavailable. Replace the checkpoint with the latest discarded upsert for that item.
