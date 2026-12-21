# Section 1: Protocol, Shared Types, Settings, Mobile Policy, and Handlers

## Goal

Define additive wire types, shared slash-command classification, `SDK_SESSION_QUEUE_CHANGED` event, queue RPC messages/payloads, `ChatSettings.followUpBehavior`, mobile WS allowlist entries, and backend handler validation.

## Files to Touch

- `packages/shared/src/constants.ts`
- `packages/shared/src/types/sdk.ts`
- `packages/shared/src/types/settings.ts`
- `packages/shared/src/utils/slash-command.ts` (new, shared single classifier across UI, manager, and drivers)
- `packages/shared/src/index.ts`
- `packages/backend/src/services/settings-store.ts`
- `packages/backend/src/ws/mobile-policy.ts`
- `packages/backend/src/handlers/session.ts`
- `packages/ui/src/stores/settings-store.ts`
- `packages/ui/src/lib/test-settings.ts`
- `packages/tui/src/opentui/test-helpers.ts`

## Tasks

### 1.1 Wire Constants & Queue Limits (`packages/shared/src/constants.ts`)

Add to `MSG`:
- `SDK_SESSION_QUEUE_CHANGED: "sdk-session:queue-changed"`
- `SDK_SESSION_QUEUE_EDIT: "sdk-session:queue-edit"`
- `SDK_SESSION_QUEUE_REMOVE: "sdk-session:queue-remove"`
- `SDK_SESSION_QUEUE_REORDER: "sdk-session:queue-reorder"`
- `SDK_SESSION_QUEUE_RESUME: "sdk-session:queue-resume"`
- `SDK_SESSION_QUEUE_PROMOTE: "sdk-session:queue-promote"`

Add shared defaults & limits:
- `DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR = "queue" as const`
- `SDK_MAX_QUEUED_PROMPTS = 20`
- `SDK_MAX_QUEUE_BYTES = 128 * 1024` (strictly inside both 256 KiB event frames and 1 MiB snapshots so queued rows are never truncated)

### 1.2 Shared Slash Command Classifier (`packages/shared/src/utils/slash-command.ts`)

Export `isSdkSlashCommandPrompt(text: string): boolean`:
- Trims leading whitespace; returns `true` iff it starts with `/` AND the first whitespace-delimited token has length > 1 AND does not contain a second `/` (so `/compact` and `/clear` are slash commands, while `/Users/foo/file.ts` or `/` alone are plain prompts).
- Used identically by UI (`SdkSessionView`, `SdkComposer`, `SdkQueuedPrompts`, mobile `feed-rows.ts`), `SdkSessionManager`, and `claude-driver.ts`.

### 1.3 Shared SDK Types (`packages/shared/src/types/sdk.ts`)

1. Add `SdkPromptFollowUpMode = "queue" | "steer"`.
2. Add `SdkQueuedPrompt`:
   ```ts
   export interface SdkQueuedPrompt {
       id: string;
       revision: number;
       text: string;
       attachments?: SdkImageAttachment[];
       createdAt: string;
       /** Echoed client correlation id when submitted with `clientMessageId`. */
       clientMessageId?: string;
       /**
        * Set when dispatch or steer failed after the request may have reached the agent
        * (e.g. transport EOF/timeout without positive rejection). Held until the user
        * explicitly sends again, edits, or removes it; never auto-drained.
        */
       deliveryState?: "uncertain";
   }
   ```
3. Add `SdkSessionQueueState`:
   ```ts
   export interface SdkSessionQueueState {
       revision: number;
       queuedPrompts: SdkQueuedPrompt[];
       queueHeld: boolean;
       activeSteering?: boolean;
   }
   ```
4. Add `SdkSessionQueueChangedEvent`:
   ```ts
   export interface SdkSessionQueueChangedEvent extends SdkSessionQueueState {
       sessionId: string;
       generation: string;
   }
   ```
5. Extend `SdkSessionSnapshot` (additive optional fields):
   - `queuedPrompts?: SdkQueuedPrompt[];`
   - `queueHeld?: boolean;`
   - `queueRevision?: number;`
   - `activeSteering?: boolean;`
6. Extend `SdkSessionSubscribeResponse` delta variant (additive optional field):
   - `queueState?: SdkSessionQueueState;` (ensures reconnecting clients that take the delta path never miss queue changes that happened while disconnected).
7. Do **NOT** emit `queue.updated` over live `SDK_SESSION_EVENT` to clients (older clients lack a `default:` branch in `applyEventToState`). Keep `queue.updated` as a backend-internal persisted record type in `sdk-session-manager.ts` (`PersistedSdkQueueRecord`) — OR keep `SdkStreamEvent` unchanged on the wire!
   - Using a dedicated `PersistedSdkQueueRecord` (`{ v: 1, timestamp, kind: "queue.checkpoint", queuedPrompts, queueHeld }`) in `.sdk.jsonl` means `SdkStreamEvent` stays 100% backward-compatible on the wire while `hydrateFromPersistedLines` and `compactSdkLogBuffer` handle queue checkpoints cleanly!
8. Extend `SdkSessionPromptPayload`:
   - `mode?: SdkPromptFollowUpMode;`
   - `clientMessageId?: string;` (validated `^[A-Za-z0-9_-]{8,64}$`)
9. Add `SdkSessionPromptResponse`:
   ```ts
   export interface SdkSessionPromptResponse {
       success: true;
       disposition: "started" | "queued" | "steered";
       queuedPromptId?: string;
       queueRevision?: number;
   }
   ```
10. Add queue mutation payloads & responses:
    - `SdkSessionQueueEditPayload`:
      ```ts
      export interface SdkSessionQueueEditPayload {
          sessionId: string;
          promptId: string;
          /** Expected prompt revision for optimistic concurrency; rejects stale concurrent edits when provided. */
          expectedRevision?: number;
          text: string;
          /** Existing claimed attachment ids to retain; omitted keeps all current attachments. */
          keepAttachmentIds?: string[];
          /** Newly uploaded pending attachment ids to claim and append. */
          attachments?: string[];
          /** When true, atomically saves and promotes/steers this prompt in one backend operation. */
          promote?: boolean;
      }
      ```
    - `SdkSessionQueueRemovePayload`: `{ sessionId: string; promptId: string }`
    - `SdkSessionQueueReorderPayload`: `{ sessionId: string; promptId: string; beforePromptId: string | null }`
    - `SdkSessionQueueResumePayload`: `{ sessionId: string; promptId?: string }`
    - `SdkSessionQueuePromotePayload`: `{ sessionId: string; promptId: string }`

### 1.4 Chat Settings (`packages/shared/src/types/settings.ts` & stores)

1. Add `followUpBehavior: SdkPromptFollowUpMode` to `ChatSettings`.
2. Update `DEFAULTS.chat` and `normalizeChatSettings` in `packages/backend/src/services/settings-store.ts` to default missing/invalid values to `"queue"`.
3. Update `packages/ui/src/stores/settings-store.ts`, `packages/ui/src/lib/test-settings.ts`, and `packages/tui/src/opentui/test-helpers.ts` with `followUpBehavior: "queue"`.

### 1.5 Mobile Policy Allowlist (`packages/backend/src/ws/mobile-policy.ts`)

1. Add to `MOBILE_SCOPED_SESSION_WS_TYPES`:
   - `MSG.SDK_SESSION_QUEUE_EDIT`
   - `MSG.SDK_SESSION_QUEUE_REMOVE`
   - `MSG.SDK_SESSION_QUEUE_REORDER`
   - `MSG.SDK_SESSION_QUEUE_RESUME`
   - `MSG.SDK_SESSION_QUEUE_PROMOTE`
2. Add to `MOBILE_SESSION_SCOPED_BROADCASTS`:
   - `MSG.SDK_SESSION_QUEUE_CHANGED`

### 1.6 Backend WS Handlers (`packages/backend/src/handlers/session.ts`)

1. Update `MSG.SDK_SESSION_PROMPT` handler:
   - Validate optional `mode` (`"queue" | "steer"`) and optional `clientMessageId` (string matching `/^[A-Za-z0-9_-]{8,64}$/`).
   - Return `SdkSessionPromptResponse` from `sendPrompt(...)`.
2. Register all 5 queue RPC handlers with strict runtime validation for every field (`sessionId`, `promptId`, `expectedRevision`, `text`, `keepAttachmentIds`, `attachments`, `promote`, `beforePromptId`).
