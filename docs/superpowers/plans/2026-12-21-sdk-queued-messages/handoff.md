# SDK Queued Messages Handoff

## Status

- Plan written: 2026-12-21
- Plan review (Codex `gpt-6.2-sol`): completed 3 rounds (R1 11 findings, R2 9 findings, R3 6 backend invariants; all resolved in plan)
- Section 1 (Protocol & Settings): done
- Section 2 (Backend Queue & Steering): done
- Section 3 (Session UI Store & Queue Control): done
- Section 4 (Desktop Composer & Settings): done
- Section 5 (Mobile Parity & Verification): done
- Diff review (Codex `gpt-6.2-sol`): completed 11 rounds; all confirmed P1/P2/P3 findings fixed with regression tests

## Key Codebase Facts

- SDK protocol types live in `packages/shared/src/types/sdk.ts`; WS message names in `packages/shared/src/constants.ts`.
- Chat settings (`ChatSettings`) live in `packages/shared/src/types/settings.ts`, normalized in `packages/backend/src/services/settings-store.ts`, defaulted in `packages/ui/src/stores/settings-store.ts`, and rendered in `packages/ui/src/components/settings/sections/DefaultsSection.tsx`.
- Backend SDK handlers are registered in `packages/backend/src/handlers/session.ts`.
- `SdkSessionManager` (`packages/backend/src/services/sdk/sdk-session-manager.ts`) owns `SdkSessionState`, `.sdk.jsonl` persistence (`enqueuePersistRecord` / `hydrateFromPersistedLines`), snapshot budgeting (`buildSnapshot`), and event broadcasting (`emitLiveEvent`).
- Claimed attachments live permanently on disk in `<sessionMediaDir>/att/<attId>.<ext>` + `<attId>.json` (`packages/backend/src/services/media/attachments.ts`).
- Drivers (`claude-driver.ts`, `codex-driver.ts`, `acp-driver.ts`) implement `SdkDriverHandle` (`packages/backend/src/services/sdk/types.ts`). Keep each driver's internal `pendingPrompts` for direct driver unit tests; `SdkSessionManager` serializes turns above them.
- `codex-driver.ts` maps `userMessage` items using `userMessageIdByTurn` (line 1548). When adding `steerPrompt` (`turn/steer`), only collapse a `userMessage` onto `existingTurnUserId` when `existingTurnUserId` is the synthetic fallback `user-${turnId}` or already mapped to the same `rawId`, so steered user messages do not overwrite the turn's original prompt.
- `claude-driver.ts` uses `@anthropic-ai/claude-agent-sdk` `SDKUserMessage`, which supports `priority?: "now" | "next" | "later"`. Steer uses `priority: "next"` and emits a `user_message` `item.upsert` on `activeTurnId` without starting a new turn.
- Shared UI store and desktop components live in `packages/session-ui/src/` (`store/sdk-session-store.ts`, `components/SdkTimeline.tsx`, `components/SdkSessionView.tsx`, `components/SdkComposer.tsx`).
- Desktop pane wrapper is `packages/ui/src/components/workspace/SdkSessionPane.tsx`.
- Mobile chat components live in `packages/mobile/src/session/` (`ChatFeed.tsx`, `Composer.tsx`) and `packages/mobile/src/lib/feed-rows.ts`.

## Session Log

- 2026-12-21: Implemented Sections 1 through 5 across `@taskflow/shared`, `@taskflow/backend`, `@taskflow/session-ui`, `@taskflow/ui`, and `@taskflow/mobile`, plus Codex `gpt-6.2-sol` diff reviews (11 rounds) and regression tests covering serialization, crash recovery, compaction, attachment lifecycle, mobile authorization, Claude/Codex/ACP steering/dispatch edge cases, and desktop/mobile UI parity. All workspace typecheck, oxlint, and test suites pass.
