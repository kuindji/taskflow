# Section 1: Shared rules and backend times

## Task 1.1: Shared rules

**Files:**
- Create: `packages/shared/src/utils/attention.ts` + `attention.test.ts`, `packages/shared/src/utils/short-elapsed.ts` + `short-elapsed.test.ts`
- Modify: `packages/shared/src/index.ts`, `packages/ui/src/lib/relative-time.ts`, `packages/mobile/src/lib/sidebar-model.ts` (`sessionRowLabel`)

**Produces:**

```ts
/** `input`: an open request whose kind the backend didn't send. */
export type AttentionReason = SdkPendingAttentionKind | "input" | "finished";
export interface Attention {
    reason: AttentionReason;
    /** ISO; null when the backend didn't send it. */
    since: string | null;
}
/** An SDK session's outcome (a finished turn or an error) nobody has viewed. */
export interface UnseenOutcome { id: string; at: string | null }
export interface AttentionFacts {
    status: SessionStatus | undefined;
    pendingCount: number;
    pendingKind: SdkPendingAttentionKind | null;
    pendingSince: string | null;
    outcome: UnseenOutcome | undefined;
}
export function attentionOf(
    session: Pick<SessionRef, "mode" | "state">,
    facts: AttentionFacts,
): Attention | null;
/** A new array: requests first, then newest first; without a valid time last in the group. Ties by session id. */
export function sortByAttention<T extends { sessionId: string; attention: Attention }>(rows: readonly T[]): T[];
export function attentionReasonText(reason: AttentionReason): string;
/** "now" under a minute and for future times, then "12m", "3h", "2d". */
export function shortElapsed(iso: string, now?: Date): string;
```

`attentionOf` goes through `displaySessionStatus`, so the list can't disagree with the dots. "finished" also needs an `outcome`: a backend from before outcomes (2026-12-18) reports `attention` for every chat with a finished turn, and such a row could never be cleared. `formatRelativeTime` becomes `shortElapsed` plus " ago", with "just now" for "now". `sessionRowLabel` takes its words for `input` and `attention` from `attentionReasonText`; its output and tones don't change. Its `attention` branch keeps honouring `pendingKind`, as now.

- [ ] **Step 1: Failing tests**

```ts
const SDK = { mode: "sdk", state: "live" } as const;
const facts = (over: Partial<AttentionFacts> = {}): AttentionFacts => ({
    status: undefined, pendingCount: 0, pendingKind: null, pendingSince: null, outcome: undefined, ...over,
});
const T1 = "2026-12-23T10:00:00.000Z", T2 = "2026-12-23T11:00:00.000Z";

test("a request wins over an unseen outcome", () => {
    expect(attentionOf(SDK, facts({ status: "attention", pendingCount: 1, pendingKind: "plan", pendingSince: T1, outcome: { id: "o", at: T2 } })))
        .toEqual({ reason: "plan", since: T1 });
});
test("a request without a kind", () => {
    expect(attentionOf(SDK, facts({ status: "attention", pendingCount: 1 }))).toEqual({ reason: "input", since: null });
});
test("a finished chat, with and without a time, and without an outcome", () => {
    expect(attentionOf(SDK, facts({ status: "attention", outcome: { id: "o", at: T2 } }))).toEqual({ reason: "finished", since: T2 });
    expect(attentionOf(SDK, facts({ status: "attention", outcome: { id: "o", at: null } }))).toEqual({ reason: "finished", since: null });
    expect(attentionOf(SDK, facts({ status: "attention" }))).toBeNull();
});
test("nothing to list", () => {
    for (const status of [undefined, "working", "initializing"] as const) expect(attentionOf(SDK, facts({ status }))).toBeNull();
    expect(attentionOf({ mode: "cli" }, facts({ status: "attention" }))).toBeNull();
    expect(attentionOf({}, facts({ status: "attention" }))).toBeNull();
    expect(attentionOf({ mode: "sdk", state: "interrupted" }, facts({ status: "attention", pendingCount: 1 }))).toBeNull();
});
```

Also: a legacy ref without `state` counts as live; `sortByAttention` on `[finished T2, question T1, finished null, approval T2, plan "garbage"]` gives `[approval T2, question T1, plan "garbage", finished T2, finished null]` and leaves its input alone; rows with equal times, and rows without any, come out in the same order when the input is reversed; the five reason texts; `shortElapsed` at 59 s "now", 60 s "1m", 59 min "59m", 60 min "1h", 24 h "1d", 5 min in the future "now".

- [ ] **Step 2:** `bun test packages/shared/src/utils/attention.test.ts packages/shared/src/utils/short-elapsed.test.ts` → fails, module not found.
- [ ] **Step 3:** Implement. Export both from `index.ts`.
- [ ] **Step 4:** Those pass, and so do the untouched `packages/ui/src/lib/relative-time.test.ts` and `packages/mobile/src/lib/sidebar-model.test.ts`.
- [ ] **Step 5:** Commit `feat(shared): decide which chats need attention`.

## Task 1.2: Times on the wire

**Files:**
- Modify: `packages/shared/src/types/ws.ts`, `packages/shared/src/types/sdk.ts`, `packages/backend/src/services/sdk/sdk-session-manager.ts`, `packages/backend/src/handlers/session.ts`
- Test: `packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts` (block "SDK status and unseen outcome"), `packages/backend/src/handlers/__tests__/session-sdk.test.ts`

**Produces (all optional):**

```ts
interface SessionStatusEvent { /** When `outcome` was recorded; null with no outcome or an unknown time. */ outcomeAt?: string | null }
interface SdkPendingRequestsChangedEvent { /** When the oldest open request opened; absent when `count` is 0. */ since?: string }
interface SdkPendingRequestsListResponse {
    /** Session id → when its oldest open request opened. */
    since?: Record<string, string>;
    /** Session id → when its unseen outcome was recorded; absent when unknown. */
    outcomeTimes?: Record<string, string>;
}
```

Manager: `unseenOutcomeId: string | null` becomes `unseenOutcome: UnseenOutcome | null`. `getUnseenOutcomeId` stays. `trackOutcome` stamps the current time. The two in `updateStatusAndPendingBroadcasts` and `pendingSummaryEvent` share one `pendingSummary(session)` returning `{ count, kind, since }`; the zero-count event in `cancelPendingRequests` stays as it is. In the summary, `since` is `createdAt` of the first entry in `pendingRequests`, the same request `kind` describes. New `getPendingRequestTimes(principal)` and `getUnseenOutcomeTimes(principal)` filter exactly like `getPendingRequestCounts` and `getUnseenOutcomes`; put that repeated filter (five existing and new getters) in one private generator.

- [ ] **Step 1: Failing tests:** a finished turn's status event has an ISO `outcomeAt`, and a second turn gets its own; a visit publishes `outcome: null, outcomeAt: null`; with two open requests that have different `createdAt` values (the fixtures there share one, so give them their own) the event's `since` is the first one's `createdAt`, and after the first is resolved `kind` and `since` are the second's; after both, `since` is absent; closing a chat with an open request sends count 0 without `since`; `SDK_PENDING_REQUESTS_LIST` returns `since` and `outcomeTimes` for a waiting and a finished chat, and for a mobile caller leaves out a Master chat in both.
- [ ] **Step 2:** `bun test packages/backend/src/services/sdk/__tests__/sdk-session-manager.test.ts packages/backend/src/handlers/__tests__/session-sdk.test.ts` → the new ones fail.
- [ ] **Step 3:** Implement. Existing tests that compare whole payloads get the new fields.
- [ ] **Step 4:** Both files pass; `bun run typecheck` passes.
- [ ] **Step 5:** Commit `feat(backend): say since when a chat waits`.

## Task 1.3: Times across an app update

**Files:**
- Modify: `packages/backend/src/services/restart-resume-file.ts`, `restart-coordinator.ts`, `restart-resumer.ts`, `sdk/sdk-session-manager.ts` (`SdkChatActivity` and its two builders, `continueAfterRestart`)
- Test: `packages/backend/tests/services/restart-{resume-file,coordinator,resumer}.test.ts`, `packages/backend/src/services/sdk/__tests__/sdk-session-queue.test.ts` (block "continuing after a restart")

**Produces:** `unreadSince: string | null` next to `unread` in the chat activity and in `continueAfterRestart`'s options; `unreadSince?: string | null` in `RestartResumeEntry`, optional because the previous version's file has none. `isEntry` accepts it absent, null or a string.

When the coordinator merges with an earlier entry, a chat that is unread now keeps its own time; one that is unread only through `earlier.unread` takes `earlier.unreadSince`. `continueAfterRestart` records a new outcome id with `at: unreadSince`, never the restart's time.

The hand-off can come late, because it waits for chats this one started. So it restores the mark only when nothing newer happened: `newerActivity`, a session flag that `trackOutcome` sets on a live `turn.started` and on every outcome it records (an error can come without a turn). Replayed records don't go through it. The flag is also in the chat activity: when it is set, the coordinator's merge takes neither `unread` nor `unreadSince` from the earlier entry, so a second restart can't bring the old mark back.

- [ ] **Step 1: Failing tests:** the file reads a list whose entries have no `unreadSince`, and rejects one where it is a number; the coordinator writes the chat's time, and in both merge cases above the right one; the resumer passes it on, and `null` for an old entry; the manager publishes `outcomeAt` equal to the given `unreadSince`; when a new turn finished before `continueAfterRestart`, its own outcome and time stay; when that turn was also viewed, the chat isn't marked again; the coordinator, with an earlier unread entry and a chat that has `newerActivity` and nothing unread, writes `unread: false`.
- [ ] **Step 2:** Run the four files → the new ones fail.
- [ ] **Step 3:** Implement; the helpers and option literals in those tests, `defaults` in the queue suite included, get `unreadSince: null`.
- [ ] **Step 4:** Run the backend suite in parts: `bash docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh`. Known failures are in `handoff.md`.
- [ ] **Step 5:** Commit `feat(backend): keep waiting times across an app update`.
