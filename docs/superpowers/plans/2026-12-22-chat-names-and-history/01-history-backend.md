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
    /** resumed: the agent was started; a terminal chat can still fall back into history within 10 seconds (1.5). read-only: SDK tab, interrupted, with the reason. not-restorable: still in history. */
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
- Modify: `packages/backend/src/services/task-store.ts`, `packages/backend/src/config.ts` (`closedChatsRoot: join(dataDir, "closed-chats")`; this instance's folder is `<root>/<instanceId>`), `packages/backend/src/services/data-dir-migrator.ts` (`"closed-chats"` in `DATA_ITEMS`)
- Test: `packages/backend/tests/services/closed-chat-store.test.ts`

**Produces:**

```ts
interface ClosedChatEntry {
    version: 1;
    ref: SessionRef;
    owner: SessionOwnerRef;
    closedAt: string;
    restoreError?: string;
    /** Set before a restore copies the transcript back: the history copy is the good one while it has content. */
    returning?: true;
}
interface ClosedChatStore {
    init(): Promise<void>;                          // loads the index; skips unreadable entries, never deletes them
    list(owner: SessionOwnerRef): ClosedChatEntry[];   // newest first
    get(sessionId: string): ClosedChatEntry | undefined;
    all(): ClosedChatEntry[];
    put(entry: ClosedChatEntry): Promise<void>;     // entry.json first, then the transcript
    patch(sessionId: string, change: (entry: ClosedChatEntry) => ClosedChatEntry): Promise<void>;
    returnTranscript(sessionId: string): Promise<void>;  // marks `returning`, then back to session-logs
    cancelReturn(sessionId: string): Promise<void>;      // a failed return: history keeps the transcript
    forget(sessionId: string): Promise<void>;       // entry only, after a restore: media stays
    remove(sessionId: string): Promise<ClosedChatEntry | undefined>;   // entry, transcript and media
    ofOwners(ownerIds: ReadonlySet<string>): ClosedChatEntry[];
    markOwnersDeleted(ownerIds: string[]): Promise<void>;   // before the owners are deleted
    deletedOwners(now: number): Promise<Set<string>>;       // drops marks older than 31 days
    expired(now: number): ClosedChatEntry[];        // closed more than 30 days ago
}
function createClosedChatStore(deps: { root: string; instanceId: string; taskStore: TaskStore; mediaStore?: MediaStore }): ClosedChatStore
```

On `TaskStore`, both under `withSessionLogMutation`:

```ts
detachSdkTranscript(ownerId: string, sessionId: string, toPath: string): Promise<void>;
attachSdkTranscript(fromPath: string, ownerId: string, sessionId: string): Promise<void>;
```

Layout: `<root>/<instanceId>/<sessionId>/entry.json` and `transcript.sdk.jsonl`. The index is in memory: one process owns an instance's folder. Reject a session id that isn't `/^[\w-]+$/` (it becomes a path).

**Entry writes.** In a Dropbox folder `writeJsonAtomic` overwrites in place, so a crash can leave a torn `entry.json`. Always write the new content to `entry.next.json` first, then to `entry.json`, then remove or empty `entry.next.json`. `init` uses `entry.next.json` when `entry.json` can't be parsed, and repairs it.

**The store has no lock of its own.** Everything that changes one entry runs in the lifecycle's `sessionQueue` for that id (1.4–1.6), so a restore, a delete and an expiry can't interleave.

**Transcript moves.** `renameSessionLog` falls back to a copy where the folder refuses renames (Dropbox), so a temp file plus rename is no way out. Make the fallback check the destination (same byte length and SHA-256) before it empties the source, and throw if it differs. Then the source is complete for as long as it has content. A crash can leave a partial destination beside it, and 1.3 picks the source.

**`cancelReturn`** must keep exactly one copy the good one at every step. History copy still has content (the copy out failed): empty the `session-logs` copy, then clear `returning`. History copy already empty (it had succeeded): clear `returning` **first**, then copy back.

**`forget`** takes the entry out of the index before it touches the disk, so a failed deletion can't leave a restored chat open to expiry or Delete. Start-up repair removes what is left.

**Deleted owners.** Tasks and projects are shared between instances, history isn't. `markOwnersDeleted` writes one small file per id, `<root>/deleted-owners/<ownerId>.json` with `{ deletedAt }`, that every instance reads. Each removes its own entries (1.4). Marks outlive the 30 days of any entry, so none is missed.

- [ ] Write failing tests:
  - put then list: newest first, only that owner's; a task and a project with the same id string don't mix.
  - put moves an existing `.sdk.jsonl` out of `session-logs`; `returnTranscript` moves it back byte for byte; both work when there is no transcript (CLI).
  - the same with a `rename` that fails with `EPERM`; a copy that comes out short throws and leaves the source untouched, in both directions.
  - `cancelReturn` after a failed return: entry listed, transcript complete in history, nothing in `session-logs`.
  - a new store on the same folder sees the entries; a corrupt `entry.json` is skipped and still on disk.
  - `expired(now)`: closed 30 days and 1 ms ago is in, 29 days ago is not.
  - a torn `entry.json` beside a complete `entry.next.json`: the entry is loaded, with `returning` if it was set. A torn `entry.next.json` beside a good `entry.json`: the good one.
  - a mark written by one store is seen by a second instance's store; after 31 days it is gone.
  - `forget` whose disk write fails: the entry is no longer in `list`, `get` or `expired`.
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

**The open list wins.** For every entry whose session id is still in an active task's or a project's `sessions` for this instance, put the transcript in `session-logs` and `forget` the entry. Which copy is the good one:

| `returning` | Rule |
|---|---|
| set | the history copy if it has content, else the one in `session-logs` |
| not set | the one in `session-logs` if it has content, else the history copy |

Whenever the history copy is the good one, repair moves it with `returnTranscript`, which sets `returning` before it copies. A crash during the repair itself is then covered by the same table.

This holds because of the write order: closing writes the entry, moves the transcript, then removes the ref; restoring adds the ref, marks `returning`, moves the transcript, reserves the resume, then forgets the entry.

**Archived tasks:** a ref of this instance on an archived task goes into history, as in 1.4. It is there because another instance archived the task (or because of a crash).

Do not delete entries because their owner can't be found: a torn or unreadable task file looks the same. A real deletion leaves a mark (1.2), and `purgeClosedChats` (1.4) acts on it.

Start-up order in `index.ts`: `mediaStore.init()`, closed-chat `init()`, `repairClosedChats`, `repairMovedSessions`, `reconcileInterruptedSessions`, `sweepOrphanSessionLogs(ids of all entries)`, then the lifecycle's `purgeClosedChats()` (1.4), and again every 24 hours. Clear that timer on shutdown.

- [ ] Write failing tests, each building the on-disk state by hand, then running repair, reconcile and the sweep:
  - crash after the entry was written, transcript not moved, ref present: ref is interrupted, transcript in `session-logs`, no entry.
  - crash after the transcript moved, ref present: same result.
  - **crash during a fallback copy**, closing (partial copy in history) and restoring (partial copy in `session-logs`, `returning` set): the complete transcript ends up in `session-logs`.
  - restore crashed after the ref was added: same result.
  - **repair itself crashes** halfway through copying from history: the next start still ends with the complete transcript.
  - **crash while `cancelReturn` copies back** (partial copy in history, `returning` cleared): the complete transcript stays in `session-logs`.
  - finished close (entry, no ref): entry and transcript untouched, and media older than 24 hours survives the sweep.
  - entry whose task file is missing: kept. With a deletion mark for that task: removed with transcript and media.
  - crash while `returning` was being written (torn `entry.json`): the transcript is back in `session-logs`.
  - archived task with one ref of this instance and one of another: the first becomes an entry with its transcript; the second is untouched.
- [ ] Run `bun test packages/backend/tests/services/closed-chat-repair.test.ts`. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(history): repair half-finished closes and restores at start-up`

## Task 1.4: Close into history

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/services/pty-manager.ts`, `packages/backend/src/handlers/task.ts` and `api/routes/task-routes.ts` (archive, delete), `packages/backend/src/handlers/project.ts` and `api/routes/project-routes.ts` (removal), `packages/backend/src/index.ts`
- Test: `packages/backend/tests/services/session-history-close.test.ts` (new), `packages/backend/tests/services/pty-manager.test.ts`; follow the fakes in `tests/fake-sdk.ts` and existing lifecycle tests

**Produces:** `SessionLifecycleDeps.closedChats?: ClosedChatStore` (absent in old tests: behave as today); `purgeClosedChats(): Promise<void>`; `withTaskCascadeRemoval` and `withProjectRemoval` take `chats: "keep" | "delete"` in their options; on `PtyManager`, `whenExited(id: string): Promise<void>` and a constructor option `onInput?(id: string, data: string): void`.

**Retiring.** `retireQueued(sessionId, owner?, { restoreError?, closedAt? })` replaces `removeSessionFromOwner` and the `deleteSessionHistory` after it, at every call site. **The caller already holds the session's queue**, and no owner lock:

1. Find the ref in its owner, active or archived. None: if history has an entry, do nothing; otherwise clean the logs as today. A second call is harmless.
2. Delete as today when: owner is master, not an agent type, `remoteControl`, the owner is being removed with `chats: "delete"`, or nothing was sent. "Nothing was sent" is `!hasPriorSdkTurns(records)` for SDK, and for CLI `ref.messaged === false` with no sent flag on its launch. `undefined` is kept. Never touch a ref of another instance.
3. Otherwise `closedChats.put({ ref, owner, closedAt: opts.closedAt ?? ref.closedAt ?? now, restoreError: opts.restoreError ?? ref.restoreError })`, with `closedAt`, `restoreError` and `flow` removed from the stored ref, then remove the ref from its owner, then delete the PTY log.
4. Broadcast the owner update as today, then `CLOSED_CHATS_CHANGED`.

If `put` fails, keep the ref as `interrupted`, log it and throw. Losing the chat is the worse outcome.

**One retirement per launch.**
- SDK: `closeClientSession` and `stopSession` add the id to `stoppingSessions` before they call `sdkSessionManager.stopSession`, and remove it when they are done or it failed. The driver's exit callback does nothing about the ref while the id is in there: the last events are still being written, and the stop retires the chat afterwards. Wait for the SDK stop outside the queue, as today.
- CLI: `cliLaunches: Map<sessionId, { token: symbol; sent: boolean }>`, replaced by each launch. An exit whose token was replaced only calls its own `opts.onSessionExited`: no retirement, no owner or tray change, no `SESSION_EXITED`.
- `PtyManager`: the exit cleanup touches the map entry only if it is still its own. `close` keeps the launch's exit promise until the process is gone; `whenExited(id)` waits for all of them and resolves at once when there are none.
- `closeClientSession` retires a CLI chat, then closes the PTY. It also cancels a CLI launch still in flight, as it does for SDK. `/done` and the flow runner keep calling `ptyManager.close`: the exit then retires the chat, and until that point it is still in the open list.

**Was anything sent.** `PtyManager.write` calls `onInput` with the bytes it writes, so every input path is covered, including the `\r` the HTTP route adds. On `\r` or the kitty Enter `\x1b[13u`, set `sent` at once, then patch `messaged: true` in the background. Both start as `Boolean(prompt)`. A resumed chat's ref keeps `messaged: true`, but its `sent` starts `false`: it means "sent during this launch", which 1.5 needs.

**Archive and delete.** `drainOwnerSessionsForRemoval` already stops sessions behind the fence and before the owner locks. That is the only safe place: a move holds the session's queue while it waits for owner locks.
- `"keep"` (archive): after the stops, re-read the owners' refs and retire each of this instance's in its queue. One failure aborts the archive, with the chats that are left still open. The handlers then no longer clear `sessions` or delete logs. Refs of other instances stay in the archived record for 1.3.
- `"delete"`: before `work`, collect the ids of the owner, its subtasks and, for a project, all its tasks, active and archived, and call `markOwnersDeleted`. After `work` succeeded, still behind the fence but outside the owner locks, remove this instance's entries of those owners.

`purgeClosedChats` runs at start-up and every 24 hours. It takes `expired(now)`, plus the entries whose owner has a deletion mark **and no record any more**: the mark of a deletion that failed must not cost a living task its history. "No record" needs a new `TaskStore.ownerRecordState(owner): Promise<"present" | "absent" | "unreadable">`: `absent` only when the task file is missing or a tombstone in both the active and the archive folder, or `projects.json` parses without the project. `getTask` returns null for a half-written file too, so it can't be used; `unreadable` waits for the next purge. Each entry is checked again, including that no open ref has its id, and removed in its session's queue, then broadcast per owner. This is also how other instances, running or not, learn of a deletion.

- [ ] Write failing tests:
  - SDK chat with a turn, closed: in history with label, `nativeSessionId`, `agentOptions`, `agentHomeDir`, `cwd`; not in the task; transcript moved; media kept.
  - SDK chat without a turn, closed: gone, no entry.
  - **SDK driver exits while the stop is still writing:** the last event is in the history transcript, and there is one entry.
  - an SDK stop that fails: the ref stays, and closing again works.
  - CLI: `messaged` false is gone; Enter sent, closed at once: entry; field absent, closed: entry; the agent exits by itself: entry; `/done`: entry.
  - typing without Enter leaves `messaged` false; `\x1b[13u` sets it; HTTP input `{ data: "hi" }` sets it.
  - shell, editor, `remoteControl`, master: no entry.
  - a flow step's entry has no `flow`.
  - closing an interrupted chat: entry.
  - archive (WebSocket and HTTP): entries for task and subtask, and still listed after unarchiving. Another instance's ref is still in the archived record. Delete: none left, no transcript or media on disk, also for a project's archived task.
  - crash after the task record is gone, before its entries are: `purgeClosedChats` removes them. A second, running instance removes its own on its next purge. A deletion that failed: the history stays.
  - a deletion mark and a half-written task file: the history stays. The same with a tombstone: removed.
  - an entry whose chat is open: purge and Delete leave its media alone.
  - closing a chat that opened read-only: the entry keeps `restoreError` and the first `closedAt`.
  - **archive while a move of one of its chats is waiting:** both finish.
  - `put` rejects: the ref is still in the task; for an archive, the task is still active.
  - **stale exit:** close a CLI chat, start a new launch for the same id, then let the first process exit: the new ref, the new PTY entry and its tray status stay, and no `SESSION_EXITED` is sent. The first launch's `onSessionExited` ran.
  - order: `TASK_UPDATED` without the ref, then `CLOSED_CHATS_CHANGED` with the owner.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Run `bun test packages/backend`. Expected: PASS. Tests that expected a closed chat's log to be deleted only change if they pass `closedChats`.
- [ ] Commit: `feat(history): keep closed chats`

## Task 1.5: Restore

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/services/native-session-discovery.ts`
- Test: `packages/backend/tests/services/session-history-restore.test.ts`

**Produces:**

```ts
restoreClosedChat(sessionId: string, opts?: { cols?: number; rows?: number; callerCtx?: ClientContext }): Promise<ClosedChatRestoreResponse>
deleteClosedChat(sessionId: string, callerCtx?: ClientContext): Promise<void>
/** false: certainly gone. null: can't tell. */
nativeConversationExists(type: AgentType, id: string, ctx: { homeDir?: string }): Promise<boolean | null>
```

Split `resumeSession` into `reserveResume(found, callerCtx)` (its phase 1, queue already held) and `launchReserved(reservation, …)` (phases 2 and 3). `resumeSession` is then one after the other, as today.

1. Outside the queue, wait for `ptyManager.whenExited(id)`, at most 5 seconds; after that, throw "The chat is still closing. Try again."
2. In the session's queue, for **every** caller, first authorize: a mobile caller needs an SDK chat, an active pairing and an active owner. Use one helper for `reserveResume`, restore and delete. Look at the entry or, when it is already restored, the open ref. Then:
   - a restore of this id is running: leave the queue and wait for its result.
   - the ref is open: return `read-only` when it is interrupted, else `resumed`.
   - no entry: throw "This chat is no longer in history."
   - the owner is gone, archived, or it or an ancestor is being removed: throw ("This task is archived. Unarchive it to restore its chats.").
   - no `nativeSessionId`, no folder, or `nativeConversationExists` is `false`: the conversation can't continue. CLI: patch the entry's `restoreError`, return `not-restorable`. SDK: do the transfer below without a reservation, with `restoreError` on the ref, return `read-only`.
   - otherwise the transfer: add the ref with `state: "interrupted"` and the entry's `closedAt`, `returnTranscript`, `reserveResume`, and `forget` **last**, all in this one queued step. Broadcast. A Resume pressed on another device now gets "already in progress".
   - If anything before `forget` throws, which includes an archive that set its fence meanwhile: `cancelReturn`, then remove the ref, then rethrow. If that fails too, start-up repair settles it. If only `forget` fails, log it and go on: the open list wins.
3. Outside the queue: `launchReserved`. A published ref carries neither `closedAt` nor `restoreError`.
4. If the launch fails, go back into the queue and act only if the ref is still open and still from this restore (the user may have closed it meanwhile). SDK: patch `restoreError`, return `read-only`. CLI: `retireQueued` with `restoreError`, return `not-restorable`.
5. CLI: keep `{ token, startedAt, closedAt }` in memory for the restore. An exit of that launch with a non-zero code within 10 seconds, with nothing sent, is a failed restore: retire it with "The agent couldn't reopen this conversation." and the original `closedAt`, both passed in. The caller already got `resumed` by then: waiting 10 seconds before every answer would be worse, and the row in history says what happened.

`nativeConversationExists`: Pi is a file check, and it is essential, because `--session` with a missing file starts an empty chat and looks like success. Claude, Codex and Kimi: look for the id in the agent's folder (table in 2.3). OpenCode and Antigravity: `null`; rule 5 covers them. Section 5 tries a missing conversation with each agent.

Reasons are the existing error messages, except: no `nativeSessionId` → "The agent never reported its conversation."; no folder → "The folder <cwd> no longer exists."; conversation gone → "The agent no longer has this conversation."

- [ ] Write failing tests:
  - SDK: same id, label and owner; the driver got `resumeNativeSessionId`; the entry is gone; the transcript is back; the ref has no `closedAt`.
  - SDK chat closed with a queued message: the message is back, `queueHeld` is true, and nothing was sent.
  - CLI: resumes with `--resume <id>` for Claude.
  - two calls at once, the second after the entry is gone: one launch, both `resumed`. When the launch fails: both `read-only`.
  - `resumeSession` right after the ref appears: refused, one launch. Closing it during the launch: back in history, no `restoreError`.
  - expiry and delete during a restore: they wait, then find nothing; media and transcript stay.
  - the transcript copy fails: the call throws, the chat is in history only.
  - **an archive sets its fence between the transfer and the reservation:** the call throws, and the entry and its transcript are in history.
  - driver rejects "No conversation found": `read-only`, ref interrupted with `restoreError`; closing it again keeps the first `closedAt`.
  - Pi with its file missing: `not-restorable`, nothing was started.
  - CLI exit code 1 after 1 second: back in history, `restorable` false, first `closedAt`. Exit code 0 after 1 second: back in history with a new `closedAt` and no error.
  - missing folder; missing `nativeSessionId`; archived owner; owner, or a subtask's parent, being removed.
  - mobile: a CLI chat is refused with the entry untouched; a pairing revoked while the call waits in the queue is refused, for restore, a joined restore and delete.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(history): restore a closed chat`

## Task 1.6: Requests and mobile access

**Files:**
- Create: `packages/backend/src/handlers/closed-chat.ts`
- Modify: `packages/backend/src/index.ts`, `packages/backend/src/ws/mobile-policy.ts`
- Test: `packages/backend/tests/handlers/closed-chat.test.ts`, and cases in `packages/backend/src/ws/auth.mobile.test.ts`

**Produces:** the three requests of 1.1, on the WebSocket only: no HTTP routes. `list` maps an entry to `ClosedChat` (`restorable: !entry.restoreError`, `reason: entry.restoreError`) and sends nothing else: no paths, options or native ids. `restore` and `delete` pass `ctx` on to the lifecycle, which broadcasts `CLOSED_CHATS_CHANGED`.

Mobile policy: `list` needs exactly one of `taskId` (active task) or `projectId` (existing project). `restore` and `delete` only need a `sessionId` here; the real check is the one in the queue (1.5), because the state can change while the request waits. Don't put them in `MOBILE_SCOPED_SESSION_WS_TYPES`: `isSessionMobileEligible` only knows open sessions. Add `CLOSED_CHATS_CHANGED` to the global broadcasts.

- [ ] Write failing tests: list by task and by project; both or neither id is an error; the response has no `cwd`, `agentOptions` or `nativeSessionId`; delete removes and broadcasts; mobile may list, restore and delete an SDK chat; mobile may not restore or delete a CLI chat, list an archived task, or do anything after revocation.
- [ ] Run both test files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Run `bun test packages/backend && bun run typecheck`. Expected: PASS.
- [ ] Commit: `feat(history): closed chat requests`
