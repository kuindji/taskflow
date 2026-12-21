# Section 5: Mobile Parity and Full Verification

## Goal

Add queued message visibility, read-only transcript gating, error routing, and Resume/Send-now/Remove controls to the mobile companion app, verify the full monorepo (`bun test`, `bun run typecheck`, `bun run lint`), and run a Codex (`gpt-6.2-sol`) diff review.

## Files to Touch

- `packages/mobile/src/lib/feed-rows.ts`
- `packages/mobile/src/session/QueuedRow.tsx` (new)
- `packages/mobile/src/session/ChatFeed.tsx`
- `packages/mobile/src/session/Composer.tsx`
- `packages/mobile/src/session/SessionScreen.tsx` / `TranscriptView.tsx` (pass `readOnly` to `ChatFeed` where read-only transcripts render)
- `packages/mobile/src/session/ChatFeed.test.tsx` (or `packages/mobile/src/lib/feed-rows.test.ts`)

## Tasks

### 5.1 Mobile Feed Rows & Queued Bubbles (`feed-rows.ts`, `QueuedRow.tsx`, `ChatFeed.tsx`)

1. Extend `FeedRow` union:
   ```ts
   | {
         kind: "queued";
         id: string;
         promptId: string | null;
         text: string;
         attachments?: SdkImageAttachment[];
         pending: boolean;
         held: boolean;
         canSendNow: boolean;
         readOnly: boolean;
     }
   ```
2. In `buildFeedRows(state, working, options)`:
   - Accept optional `readOnly?: boolean`.
   - Append deduplicated rows for `state.queuedPrompts` and `state.optimisticQueuedPrompts` at the end of the feed.
   - `canSendNow` is `!readOnly && ((!working && state.queueHeld) || (working && state.snapshotMeta.activeSteering === true && state.pendingRequests.length === 0 && !state.queueHeld && !isSdkSlashCommandPrompt(text)))`.
3. Create `QueuedRow.tsx`:
   - Right-aligned dashed-border bubble (`borderStyle: "dashed"`) using theme muted tokens.
   - Displays full message text + attachment count/thumbnails.
   - When `!row.readOnly && !row.pending`: shows compact inline "Send now" (when `row.canSendNow`) and "Remove" buttons, disabled while busy.
   - When `row.pending`: shows `"Saving…"`.
4. Wire `QueuedRow` in `ChatFeed.tsx`:
   - Pass `readOnly` through from `TranscriptView` / `ChatFeed` props.
   - Route `promoteQueuedPrompt` and `removeQueuedPrompt` failures to the existing error banner/toast path (never silently swallowed).

### 5.2 Mobile Composer Support (`Composer.tsx`)

1. Read `followUpBehavior` from `useMobileStore((s) => s.settings?.chat?.followUpBehavior ?? "queue")`, plus `queueHeld`, `queuedPrompts.length`, `activeSteering`, and `pendingRequests.length` from `useSdkSessionStore`.
2. Pass `mode` (`"steer"` only when `followUpBehavior === "steer"` and running + `activeSteering` + no pending requests + `!queueHeld` + not a slash command, else `"queue"` when busy/held) and `sessionKey` for optimistic queued rendering to `store.sendPrompt(...)`.
3. When `!working && queueHeld && queuedPrompts.length > 0 && draft.trim().length === 0 && drafts.length === 0`: show a Resume action on the primary button calling `store.resumeQueue(transport, sessionId)` and routing errors to `setError`.

### 5.3 Full Verification & Codex Diff Review

1. Run unit tests across all affected packages:
   - `bun test packages/shared packages/backend/src/services/sdk packages/backend/src/handlers/__tests__/session-sdk.test.ts packages/backend/src/services/__tests__/settings-store.test.ts packages/backend/src/services/media packages/backend/src/ws packages/session-ui packages/ui packages/mobile`
2. Run monorepo typecheck and lint:
   - `bun run typecheck`
   - `bun run lint`
3. Run Codex diff review (`codex exec review -m gpt-6.2-sol -c sandbox_mode=read-only --uncommitted`), independently verify every finding, fix all real issues, re-run verification, and update `handoff.md`.
