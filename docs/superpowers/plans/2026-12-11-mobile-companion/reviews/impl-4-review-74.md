The patch can prematurely complete ACP turns, misreport live Plan mode and file operations, and lose streamed search results on restart after a crash. Backend typechecking and the ACP protocol tests passed; filesystem-dependent tests were blocked by the read-only sandbox.

Full review comments:

- [P2] Ignore ACP idle updates before the prompt is sent — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2579-2582
  When a resumed ACP v2 Kimi session waits for skill discovery, `activeTurn` already exists even though `session/prompt` has not been sent. A delayed resume `idle` update can settle that turn. A fake peer reproduced the prompt being marked completed immediately after dispatch, with its ensuing assistant output dropped. Ignore idle updates until dispatch begins while still accepting completion before the RPC acknowledgment, as required by the [ACP turn contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L40-L42).

- [P2] Verify the peer entered Plan mode before publishing it — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:5545-5551
  If a live mode setter returns `configOptions` that still report `default`, `applyModePatch` overwrites the effective mode with `plan` and reports success. A fake peer using the captured Kimi config reproduced a snapshot with `mode: "plan"` and `options.mode: "default"`. The user sees Plan mode while the agent remains in its normal execution mode. Validate the returned mode before publishing success, as startup already does.

- [P2] Checkpoint structured search results while they stream — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2962-2971
  When an ACP search streams structured matches, this branch buffers subsequent chunks without sending them to `SdkSessionManager`. A fake peer streamed 257 matches, including a chunk over 4 KiB, but the transcript received only an empty search card until completion. If the backend crashes first, the received matches are lost. Persist append-only search output at the [documented streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) without rebuilding the full result list on every chunk.

- [P2] Keep explicit ACP file operations ahead of patch inference — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1439-1446
  When a v2 event reports an explicit file operation and also carries raw patch text for that path, the inferred patch operation can replace the explicit one before its provenance is checked. A codec check reproduced a structured `copy` becoming `edit` when the raw patch described an update to the destination. Use raw patch headers only when the peer did not provide an explicit operation.
