# Section 1: History backend

Closing moves a chat into history; restoring brings it back. No UI.

Main existing code: `packages/backend/src/services/session-lifecycle.ts` (`removeSessionFromOwner` ~1016, SDK `onExit` ~1665, CLI `onExit` ~2263, `resumeSession` ~2777, `closeClientSession` ~3210), `packages/backend/src/services/task-store.ts` (session logs ~2352–2470, sweep ~389).

## Task 1.1: Shared types and messages

**Files:**
- Create: `packages/shared/src/types/closed-chat.ts`
- Modify: `packages/shared/src/types/task.ts` (`SessionRef`), `packages/shared/src/constants.ts` (`MSG`), `packages/shared/src/index.ts`

**Produces:**

```ts
interface ClosedChat {
    id: string;
    type: AgentType;
    mode: SessionMode;
    label: string;
    createdAt: string;
    closedAt: string;
    /** False once a restore failed; clicking still tries again. */
    restorable: boolean;
    reason?: string;
}
interface ClosedChatListPayload { taskId?: string; projectId?: string }      // exactly one
interface ClosedChatListResponse { chats: ClosedChat[] }                     // newest closedAt first
interface ClosedChatRestorePayload { sessionId: string; cols?: number; rows?: number }
interface ClosedChatRestoreResponse {
    sessionId: string;
    /** resumed: live tab. read-only: SDK tab, interrupted, with the reason. not-restorable: still in history. */
    outcome: "resumed" | "read-only" | "not-restorable";
    reason?: string;
}
interface ClosedChatDeletePayload { sessionId: string }
interface ClosedChatsChangedPayload { taskId?: string; projectId?: string }
```

`MSG`: `CLOSED_CHAT_LIST: "closed-chat:list"`, `CLOSED_CHAT_RESTORE: "closed-chat:restore"`, `CLOSED_CHAT_DELETE: "closed-chat:delete"`, `CLOSED_CHATS_CHANGED: "closed-chat:changed"`.

New optional `SessionRef` fields, each with a doc comment. Older apps ignore them:

```ts
/** CLI: whether anything was sent. Absent on records from before this field: unknown. */
messaged?: boolean;
/** Set by a restore until the chat resumes: when it was first closed. */
closedAt?: string;
/** Why the last restore could not continue the conversation. Cleared when the chat resumes. */
restoreError?: string;
```

- [ ] Add the types, messages, fields and exports.
- [ ] Run `bun run typecheck`. Expected: no errors.
- [ ] Commit: `feat(history): closed chat types and messages`

## Task 1.2: Closed-chat store

**Files:**
- Create: `packages/backend/src/services/closed-chat-store.ts`
- Modify: `packages/backend/src/services/task-store.ts`, `packages/backend/src/config.ts` (`closedChatsDir: join(dataDir, "closed-chats", instanceId)`), `packages/backend/src/services/data-dir-migrator.ts` (`"closed-chats"` in `DATA_ITEMS`)
- Test: `packages/backend/tests/services/closed-chat-store.test.ts`

**Produces:**

```ts
interface ClosedChatEntry { version: 1; ref: SessionRef; owner: SessionOwnerRef; closedAt: string; restoreError?: string }
interface ClosedChatStore {
    init(): Promise<void>;                          // loads the index; skips unreadable entries, never deletes them
    list(owner: SessionOwnerRef): ClosedChatEntry[];   // newest first
    get(sessionId: string): ClosedChatEntry | undefined;
    all(): ClosedChatEntry[];
    put(entry: ClosedChatEntry): Promise<void>;     // entry.json first, then the transcript
    patch(sessionId: string, change: (entry: ClosedChatEntry) => ClosedChatEntry): Promise<void>;
    returnTranscript(sessionId: string): Promise<void>;  // back to session-logs under the owner id
    forget(sessionId: string): Promise<void>;       // entry only, after a restore: media stays
    remove(sessionId: string): Promise<ClosedChatEntry | undefined>;   // entry, transcript and media
    removeOwners(ownerIds: string[]): Promise<void>;
    expire(now: number): Promise<ClosedChatEntry[]>;
}
function createClosedChatStore(deps: { dir: string; taskStore: TaskStore; mediaStore?: MediaStore }): ClosedChatStore
```

On `TaskStore`, both under `withSessionLogMutation` and through `renameSessionLog` (it has the copy fallback):

```ts
detachSdkTranscript(ownerId: string, sessionId: string, toPath: string): Promise<void>;
attachSdkTranscript(fromPath: string, ownerId: string, sessionId: string): Promise<void>;
```

Layout: `<closedChatsDir>/<sessionId>/entry.json` and `transcript.sdk.jsonl`. Write JSON with `writeJsonAtomic`. The index is in memory: one process owns an instance's folder. Serialize per session with a `KeyedQueue`. Reject a session id that isn't `/^[\w-]+$/` (it becomes a path).

- [ ] Write failing tests:
  - put then list: newest first, only that owner's; a task and a project with the same id string don't mix.
  - put moves an existing `.sdk.jsonl` out of `session-logs`; `returnTranscript` moves it back byte for byte; both work when there is no transcript (CLI).
  - a new store on the same folder sees the entries; a corrupt `entry.json` is skipped and still on disk.
  - `expire(now)`: an entry closed 30 days and 1 ms ago is removed with its transcript and media; one closed 29 days ago stays.
  - `removeOwners(["t1"])` removes entry, transcript and media of `t1` only.
  - `forget` leaves the media folder in place; `remove` deletes it.
- [ ] Run `bun test packages/backend/tests/services/closed-chat-store.test.ts`. Expected: FAIL, module not found.
- [ ] Implement. Run again. Expected: PASS.
- [ ] Commit: `feat(history): closed chat store`

## Task 1.3: Start-up repair and sweeps

**Files:**
- Create: `packages/backend/src/services/closed-chat-repair.ts`
- Modify: `packages/backend/src/services/task-store.ts` (`sweepOrphanSessionLogs(extraKnownMediaIds?: ReadonlySet<string>)`), `packages/backend/src/index.ts` (~220)
- Test: `packages/backend/tests/services/closed-chat-repair.test.ts`

**Produces:** `repairClosedChats(deps: { store: ClosedChatStore; taskStore: TaskStore; instanceId: string }): Promise<void>`

One rule: **the open list wins.** For every entry whose session id is still in a task's (active or archived) or project's `sessions` for this instance, call `returnTranscript`, then `forget`. It holds because of the write order in 1.4: closing writes the entry, moves the transcript, then removes the ref; restoring adds the ref, moves the transcript, then forgets the entry.

Do not delete entries because their owner can't be found: a torn or unreadable task file looks the same. Those entries go when they expire.

Start-up order in `index.ts`: `mediaStore.init()`, closed-chat `init()`, `repairClosedChats`, `repairMovedSessions`, `reconcileInterruptedSessions`, `sweepOrphanSessionLogs(ids of all entries)`, `expire(Date.now())`. Then `expire` every 24 hours, broadcasting `CLOSED_CHATS_CHANGED` per affected owner. Clear that timer on shutdown.

- [ ] Write failing tests, each building the on-disk state by hand, then running repair, reconcile and the sweep:
  - crash after the entry was written, transcript not moved, ref present: ref is interrupted, transcript in `session-logs`, no entry.
  - crash after the transcript moved, ref present: same result.
  - restore crashed after the ref was added: same result.
  - finished close (entry, no ref): entry and transcript untouched, and media older than 24 hours survives the sweep.
  - entry whose task file is missing: kept.
- [ ] Run `bun test packages/backend/tests/services/closed-chat-repair.test.ts`. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(history): repair half-finished closes and restores at start-up`

## Task 1.4: Close into history

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/handlers/session.ts` (`SESSION_INPUT`), `packages/backend/src/handlers/task.ts` (`stopTaskSessions`, delete), `packages/backend/src/api/routes/session-routes.ts` (input ~179, close), `packages/backend/src/api/routes/task-routes.ts` (archive ~385, delete), `packages/backend/src/handlers/project.ts` and `api/routes/project-routes.ts` (removal), `packages/backend/src/services/pty-manager.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/tests/services/session-history-close.test.ts` (new); follow the fakes in `tests/fake-sdk.ts` and existing lifecycle tests

**Produces, on the lifecycle:**

```ts
retireSession(sessionId: string, owner?: SessionOwner, opts?: { restoreError?: string }): Promise<void>;
noteTerminalInput(sessionId: string, data: string): void;
```

and `SessionLifecycleDeps.closedChats?: ClosedChatStore` (absent in old tests: behave as today), `PtyManager.whenExited(id: string): Promise<void>` (resolves at once for an unknown id).

`retireSession` replaces `removeSessionFromOwner` and the `deleteSessionHistory` that follows it, at every call site. It runs inside the session's queue, like today:

1. Find the ref. None: clean the logs as today and return, so a second call is harmless.
2. Delete as today when: owner is master, not an agent type, `remoteControl`, another instance, or nothing was sent. "Nothing was sent" is `!hasPriorSdkTurns(records)` for SDK and `ref.messaged === false` for CLI. `undefined` is kept.
3. Otherwise `closedChats.put({ ref, owner, closedAt: ref.closedAt ?? now, restoreError: opts?.restoreError ?? ref.restoreError })`, with `closedAt`, `restoreError` and `flow` removed from the stored ref, then remove the ref from its owner, then delete the PTY log.
4. Broadcast the owner update as today, then `CLOSED_CHATS_CHANGED`.

If step 3's `put` fails, keep the ref as `interrupted` and log the error. Losing the chat is the worse outcome.

CLI refs are created with `messaged: Boolean(prompt)`; a resumed one gets `true`. `noteTerminalInput` patches `messaged: true` once, when `data` contains `\r` or the kitty Enter `\x1b[13u`. Call it from both input paths. It must not delay or reorder the write.

Stale exits: give each CLI launch its own token in a `Map<sessionId, symbol>`. `onExit` retires only when its token is still current. `closeClientSession` retires a CLI chat, then closes the PTY.

Archiving retires the task's and subtasks' chats before `sessions` is cleared. Deleting a task or project calls `closedChats.removeOwners` for it and its subtasks, active and archived.

- [ ] Write failing tests:
  - SDK chat with a turn, closed: in history with label, `nativeSessionId`, `agentOptions`, `agentHomeDir`, `cwd`; not in the task; transcript moved; media kept.
  - SDK chat without a turn, closed: gone, no entry.
  - CLI: `messaged` false is gone; Enter sent, closed: entry; field absent, closed: entry; the agent exits by itself: entry.
  - typing without Enter leaves `messaged` false; `\x1b[13u` sets it.
  - shell, editor, `remoteControl`, master: no entry.
  - a flow step's entry has no `flow`.
  - closing an interrupted chat: entry.
  - archive (WebSocket and HTTP): entries for task and subtask, and still listed after unarchiving. Delete: none left, no transcript or media on disk.
  - `put` rejects: the ref is still in the task.
  - **stale exit:** close a CLI chat, register a new launch for the same id, then fire the first launch's exit: the new ref stays.
  - order: `TASK_UPDATED` without the ref, then `CLOSED_CHATS_CHANGED` with the owner.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Run `bun test packages/backend`. Expected: PASS. Tests that expected a closed chat's log to be deleted only change if they pass `closedChats`.
- [ ] Commit: `feat(history): keep closed chats`

## Task 1.5: Restore

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts`
- Test: `packages/backend/tests/services/session-history-restore.test.ts`

**Produces:** `restoreClosedChat(sessionId: string, opts?: { cols?: number; rows?: number; callerCtx?: ClientContext }): Promise<ClosedChatRestoreResponse>`

1. Share one promise per session id between simultaneous calls. If the id is already in an open list, return `resumed`.
2. Refuse when the owner is gone, archived or being removed ("This task is archived. Unarchive it to restore its chats."). For a mobile caller, apply `resumeSession`'s checks (SDK only, pairing active, owner active).
3. CLI: wait for `ptyManager.whenExited(id)`, at most 5 seconds; after that, throw "The chat is still closing. Try again."
4. In the session's queue: add the ref to the owner with `state: "interrupted"` and `closedAt` from the entry, `returnTranscript`, `forget`. Broadcast.
5. Call `resumeSession`. A published ref carries neither `closedAt` nor `restoreError`.
6. On failure, SDK: patch the ref with `restoreError`, return `read-only`. CLI: `retireSession` with `restoreError`, return `not-restorable`.
7. A restored CLI chat that exits with a non-zero code within 10 seconds, without Enter having been sent, counts as a failed restore: retire it with `restoreError` "The agent couldn't reopen this conversation." and its original `closedAt`.

Reasons are the existing error messages, except: no `nativeSessionId` → "The agent never reported its conversation."; `cwd` doesn't exist → "The folder <cwd> no longer exists." Check both before launching.

- [ ] Write failing tests:
  - SDK: same id, label and owner; the driver got `resumeNativeSessionId`; the entry is gone; the transcript is back; the ref has no `closedAt`.
  - SDK chat closed with a queued message: the message is back, `queueHeld` is true, and nothing was sent.
  - CLI: resumes with `--resume <id>` for Claude.
  - two calls at once: one launch, both `resumed`.
  - driver rejects "No conversation found": `read-only`, ref interrupted with `restoreError`; closing it again keeps the first `closedAt`.
  - CLI exit code 1 after 1 second: back in history, `restorable` false, first `closedAt`. Exit code 0 after 1 second: back in history with a new `closedAt` and no error.
  - missing folder; missing `nativeSessionId`; archived owner; owner being removed.
  - mobile caller with a CLI chat: refused, entry untouched.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(history): restore a closed chat`

## Task 1.6: Requests and mobile access

**Files:**
- Create: `packages/backend/src/handlers/closed-chat.ts`
- Modify: `packages/backend/src/index.ts`, `packages/backend/src/ws/mobile-policy.ts`
- Test: `packages/backend/tests/handlers/closed-chat.test.ts`, and cases in `packages/backend/src/ws/auth.mobile.test.ts`

**Produces:** the three requests of 1.1. `list` maps an entry to `ClosedChat` (`restorable: !entry.restoreError`, `reason: entry.restoreError`) and sends nothing else: no paths, options or native ids. `delete` runs in the session's queue and broadcasts `CLOSED_CHATS_CHANGED`.

Mobile: `list` needs exactly one of `taskId` (active task) or `projectId` (existing project). `restore` and `delete` need an SDK entry whose owner is active; look it up in the closed-chat store, since `isSessionMobileEligible` only knows open sessions. Add `CLOSED_CHATS_CHANGED` to the global broadcasts.

- [ ] Write failing tests: list by task and by project; both or neither id is an error; the response has no `cwd`, `agentOptions` or `nativeSessionId`; delete removes and broadcasts; mobile may list, restore and delete an SDK chat; mobile may not restore or delete a CLI chat, list an archived task, or do anything after revocation.
- [ ] Run both test files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Run `bun test packages/backend && bun run typecheck`. Expected: PASS.
- [ ] Commit: `feat(history): closed chat requests`
