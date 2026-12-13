Changes required: compaction can leave retained search results without match previews, and model changes made by option ID can cause effort resets to select the wrong value. Backend typechecking and all 18 ACP protocol tests passed; the read-only sandbox blocked SDK tests that require filesystem writes.

Full review comments:

- [P2] Rebuild search previews from retained output after compaction — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1066-1073
  When log compaction drops an oversized search result’s original upsert but retains its output chunks, `TaskStore` writes a metadata checkpoint without `matches`. Replay excludes those chunks from preview reconstruction because they carry `replaceFileSearchOutput`. A read-only reproduction using the production compaction limit returned a completed search card with 8,000 reported matches and no file paths, even though the detail endpoint could still read the retained output.

- [P2] Refresh the effort default when changing models by option ID — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:5581-5584
  When a client changes models through `setConfig({ options: { model: … } })` and the peer selects a different default effort, the generic setter updates the active model but leaves `sessionDefaultEffort` tied to the previous one. In a fake-peer check, clearing the effort after the same model switch restored `medium` through the top-level `model` field but `high` through the advertised option ID. Route both forms through the same model-setting logic ([ACP configuration plan](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L39)).
