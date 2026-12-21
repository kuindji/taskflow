# SDK Queued Messages & Active Steering Implementation Plan

**Goal:** Give Taskflow's SDK chat sessions t3code-style queued follow-up messages and optional mid-turn steering: messages sent while the agent is working appear immediately in the timeline footer with dashed borders, support Send now, Edit, Reorder, and Remove, pause instead of vanishing on Interrupt/Stop, survive reconnects and session resumes, and support configurable Queue vs. Steer follow-up behavior.

## Architecture Summary

- **Single source of truth in `SdkSessionManager`.** Queue state (`queuedPrompts: SdkQueuedPrompt[]`, `queueHeld: boolean`, `queueRevision: number`, `activeSteering: boolean`) lives on `SdkSessionState` / `LiveSdkSession` in `packages/backend/src/services/sdk/sdk-session-manager.ts`. Direct driver `pendingPrompts` stays intact for low-level driver tests, while `SdkSessionManager` serializes turns above them.
- **Backward-compatible wire delivery.** Live queue updates are sent as a dedicated session-scoped WS event `MSG.SDK_SESSION_QUEUE_CHANGED` (NOT inside the sequenced `SDK_SESSION_EVENT` stream, because older clients' `applyEventToState` reducer has no `default:` branch and would corrupt session state to `undefined`). `SdkSessionSnapshot` and `SDK_SESSION_SUBSCRIBE` delta responses also carry additive queue fields (`queuedPrompts`, `queueHeld`, `queueRevision`, `activeSteering`). Updated clients also add a safe `default:` branch in `applyEventToState`.
- **Durable persistence through compaction and bounded admission.** `queue.updated` checkpoints are persisted in `.sdk.jsonl` (awaiting append before acknowledging queue mutations), preserved across `TaskStore.compactSdkLogBuffer` (including empty checkpoints so drained queues never resurrect), and bounded before admission (`SDK_MAX_QUEUED_PROMPTS = 20`, `SDK_MAX_QUEUE_BYTES = 128 KiB`) so live broadcasts and snapshots never truncate editable rows.
- **Reservation, single scheduler, and Stop as an in-flight op.** Drains and promotions reserve a queued entry by `(promptId, revision)` before any `await` (including before persistence waits for Save-and-Send and idle Send-now), persist queue checkpoints before committing live state (so append failures never diverge), distinguish definitive pre-delivery rejections from uncertain post-write failures (`deliveryState: "uncertain"`), model `interrupt()` with `stoppingCount` + `stopGeneration` so concurrent sends cannot escape the hold across attachment claiming, and route all drain triggers through one scheduler function.
- **Attachments claimed on enqueue & validated as a combined budget.** Pending uploads are claimed into `att/` on enqueue and resolved from manifests on disk via `AttachmentStore.resolveClaimed()` at dispatch time (including after restart). Edits enforce `MEDIA_LIMITS.maxAttachments` (10), `MEDIA_LIMITS.maxAttachmentBytesPerMessage` (20 MiB), and canonical ID uniqueness across retained + newly uploaded attachments on both frontend and backend.
- **Capability-gated active steering.** `SdkDriverHandle` adds optional `activeSteering`, `validatePrompt`, and `steerPrompt`. Claude implements steering via `priority: "next"` with steer UUID tracking through frame attribution, result matching, and `still_queued` interrupt checks. Codex implements steering via `turn/steer` with `clientUserMessageId` correlation, non-destructive multi-`userMessage` dedup, and automatic capability downgrade on `-32601` / `-32600` unsupported errors. ACP omits `activeSteering` and always queues while running.
- **UI parity across desktop and mobile.** Desktop forwards `SDK_SESSION_QUEUE_CHANGED` in `packages/ui/src/lib/sdk-transport.ts`, merges buffered queue updates with in-flight subscribe snapshots/deltas by `(generation, revision)`, renders `SdkQueuedPrompts` in `SdkTimeline`'s footer with full actions (Send now, Edit in composer with independent text and attachment controllers so normal drafts stay alive, Move up/down, Remove, collapse > 3 rows, uncertain-delivery badge), composer Queue/Steer/Resume/Save-edit icons, `Mod+Enter` invert shortcut, `Mod+Shift+Enter` send-first-queued shortcut, and `ChatSettings.followUpBehavior` in Settings. Mobile (`@taskflow/mobile`) adds the 5 queue RPCs and `SDK_SESSION_QUEUE_CHANGED` to `mobile-policy.ts`, renders queued rows in `ChatFeed` (respecting read-only transcript mode), and adds composer Resume support.

## Sections

| # | File | Scope | Depends on |
|---|---|---|---|
| 1 | [01-protocol-and-settings.md](2026-12-21-sdk-queued-messages/01-protocol-and-settings.md) | Shared SDK queue types, slash-command classifier, `SDK_SESSION_QUEUE_CHANGED` event, queue RPC messages/payloads, `ChatSettings.followUpBehavior`, mobile policy allowlist, and backend handler validation | none |
| 2 | [02-backend-queue-and-steering.md](2026-12-21-sdk-queued-messages/02-backend-queue-and-steering.md) | `AttachmentStore.resolveClaimed` + combined budget claim, `TaskStore.compactSdkLogBuffer` queue checkpoint preservation, `SdkSessionManager` queue ownership/reservation/scheduler/persistence/hold/mutations, Claude & Codex `steerPrompt` with delivery tracking & capability downgrade | 1 |
| 3 | [03-session-ui-store-and-queue-control.md](2026-12-21-sdk-queued-messages/03-session-ui-store-and-queue-control.md) | `useSdkSessionStore` queue state, `SDK_SESSION_QUEUE_CHANGED` subscription, `clientMessageId` + `queueRevision` optimistic reconciliation, safe reducer `default:` branch, independent queued-edit store, and `SdkQueuedPrompts` in `SdkTimeline` footer | 1, 2 |
| 4 | [04-desktop-composer-and-settings.md](2026-12-21-sdk-queued-messages/04-desktop-composer-and-settings.md) | `SdkSessionView` edit-in-composer orchestration (independent draft & attachment drafts, atomic save+promote), `SdkComposer` queue/steer/resume/edit icons, combined attachment budget enforcement, shortcuts, `SdkSessionPane`, and Settings `DefaultsSection` | 3 |
| 5 | [05-mobile-parity-and-verification.md](2026-12-21-sdk-queued-messages/05-mobile-parity-and-verification.md) | Mobile `ChatFeed` queued rows (with read-only transcript gating & error routing) + `Composer` Resume/queue support, full verification (`bun test`, `bun run typecheck`, `bun run lint`), and Codex diff review (`gpt-6.2-sol`) | 2, 3, 4 |

## Handoff

See [handoff.md](2026-12-21-sdk-queued-messages/handoff.md).

## Global Constraints

- Additive wire changes only: older clients ignore `SDK_SESSION_QUEUE_CHANGED` and extra fields on `SdkSessionSnapshot` / delta responses; `SDK_SESSION_EVENT` never emits unknown event types to legacy subscribers; `MOBILE_PROTOCOL_VERSION` is not bumped.
- CLI (PTY) sessions are unchanged.
- Settings scope: `ChatSettings.followUpBehavior` follows the same per-client settings scope as `ChatSettings.hideWorkDetails` (primary settings on desktop, connected backend settings on mobile).
- No `as any`, no disabling oxlint rules, no unused exports, no new dependencies.
- Stage files explicitly, no co-authored-by trailers in commits.
- Verify with `bun test`, `bun run typecheck`, `bun run lint`, and Codex review (`-m gpt-6.2-sol`).
