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
export function groupOpenChats<T extends { sessionId: string; createdAt: string; state: ChatState }>(
    rows: readonly T[],
): ChatGroup<T>[];
/** The branch a chat's files are on; null when none is checked out or known. */
export function chatBranch(
    worktree: Task["worktree"] | null,          // null: a chat of the project itself. A subtask: its parent's.
    reported: string | null | undefined,        // from the worktree's own change stats; undefined: none yet
    projectBranch: string | null | undefined,
): string | null;
/** `shortElapsed`, or null when `iso` isn't a date. */
export function chatAge(iso: string, now: Date): string | null;
```

`chatBranch`, by `getWorktreeState(worktree)`: no worktree gives `projectBranch`; ready gives `reported`, and `worktree.branch` only while `reported` is undefined (a reported null is a detached HEAD and stays null); pending and failed give null.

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
| `initializing` of a chat (`mode: "sdk"`) that isn't `resuming`: no message yet | idle | not started | none |
| `initializing`, or state `resuming` | working | starting | initializing |
| else | idle | idle | undefined |

- [ ] **Step 1: Tests.** One test per table row, plus:
  - SDK with status `attention` and no attention record is `idle` (a backend from before outcomes).
  - `groupOpenChats` returns groups in the order of `ChatGroupId` above and leaves empty ones out.
  - Newest `createdAt` first; an invalid date last; equal dates by session id, the same for a reversed input.
  - The input array isn't changed.
  - `chatBranch`: each state above, a detached HEAD, and a branch switched inside the worktree (the reported one wins).
  - `chatAge("", now)` is null.
- [ ] **Step 2:** `bun test packages/shared/src/utils/chat-list.test.ts` fails: module not found.
- [ ] **Step 3:** Implement. Titles are in the index.
- [ ] **Step 4:** The test passes; `bun run --filter '@taskflow/shared' typecheck` is clean.
- [ ] **Step 5:** Commit `feat(shared): group and order open chats`.
