# Section 1: Shared order and groups

**Files:** create `packages/shared/src/utils/chat-list.ts` and `chat-list.test.ts` beside it; export it from `packages/shared/src/index.ts` next to `./utils/attention`.

**Produces:**

```ts
export type ChatGroupId = "needs-you" | "your-turn" | "unsent" | "working" | "idle" | "interrupted";
export interface ChatState {
    group: ChatGroupId;
    /** In words: "needs approval", "working"… */
    text: string;
    /** What the dot shows; undefined is a hollow ring. */
    status: DisplaySessionStatus | undefined;
}
export function chatStateOf(
    session: Pick<SessionRef, "mode" | "state">,
    status: DisplaySessionStatus | undefined,
    attention: Attention | null,
): ChatState;
export interface ChatGroup<T> { id: ChatGroupId; title: string; rows: T[] }
export function groupChats<T extends { sessionId: string; createdAt: string; state: ChatState }>(
    rows: readonly T[],
): ChatGroup<T>[];
```

`ChatGroupId` and `ChatGroup` are exported only if a client names them.

Rules of `chatStateOf`, first match wins:

| Case | Group | Text | Status |
|---|---|---|---|
| attention `unsent` | unsent | `attentionReasonText` | the one given |
| attention `finished` | your-turn | `attentionReasonText` | attention |
| other attention | needs-you | `attentionReasonText` | input |
| state `interrupted` | interrupted | interrupted | undefined |
| not SDK, status `attention` | your-turn | your turn | attention |
| `working` | working | working | working |
| `initializing`, or state `resuming` | working | starting | initializing |
| else | idle | idle | undefined |

- [ ] **Step 1: Tests.** One test per table row, plus:
  - SDK with status `attention` and no attention record is `idle` (a backend from before outcomes).
  - `groupChats` returns groups in the order of `ChatGroupId` above and leaves empty ones out.
  - Newest `createdAt` first; an invalid date last; equal dates by session id, the same for a reversed input.
  - The input array isn't changed.
- [ ] **Step 2:** `bun test packages/shared/src/utils/chat-list.test.ts` fails: module not found.
- [ ] **Step 3:** Implement. Titles are in the index.
- [ ] **Step 4:** The test passes; `bun run --filter '@taskflow/shared' typecheck` is clean.
- [ ] **Step 5:** Commit `feat(shared): group and order open chats`.
