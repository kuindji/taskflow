# Section 3: phone access in the backend

> Since `main` was merged on 2026-12-24, master sessions are open to phones like any other. What this section says about refusing them, and `evictPhones`, no longer holds.

After this section a phone can do everything the app will need, provable over the socket. The app doesn't change.

### Task 3.1: Terminal messages and delivery

**Files:**
- Modify: `packages/backend/src/ws/mobile-policy.ts`, `packages/backend/src/ws/server.ts`, `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/src/ws/mobile-policy.test.ts`, `packages/backend/src/ws/auth.mobile.test.ts`

**Interfaces:**
- Consumes: `TerminalViewers.isAttached`, `noteActivity`, `evictPhones` (2.2).
- Produces:

```ts
// session-lifecycle.ts. /** Throws unless a phone may use this running terminal now. From memory, no disk read. */
assertLiveTerminalForMobile(sessionId: string, ctx: ClientContext): void;
/** A running or saved one. Also added to MobileWsGuardDeps. */
isTerminalMobileEligible(sessionId: string): Promise<boolean>;
createMobileBroadcastFilter(
    isSessionVisible: (sessionId: string) => boolean,
    isTerminalAttached: (clientId: string, sessionId: string) => boolean,
): (event: WsEvent, client: { clientId: string }) => boolean;
```

Eligible: a CLI session whose owner is an active task or an existing project that isn't being removed. Never master, never SDK.

- **Attach, snapshot and input need a running terminal.** The guard lets them through and the handler calls `assertLiveTerminalForMobile` in the same tick as the write or attach, so nothing can change in between and frames keep their order. Without a running one they fail with `This terminal isn't running`; the disk lookup in the input handler is for local clients only. Detach always succeeds.
- **The owner check for a running terminal** is `isOwnerVisibleToMobileBroadcast`: a task or project, not master, not being removed. A task that another Taskflow instance archived keeps its terminal usable from the phone until the process ends. That is accepted: it is still running on the owner's machine.
- **History** also works for a saved one. A ref without a `mode` is CLI, as in `resolveEffectiveMode`.
- **`TERMINAL_RESIZE` stays refused:** the app only attaches.
- **A move to master, or the removal of its owner, takes effect at once:** `moveSession` calls `evictPhones`. Snapshot and history check again before they return, history inside the session's queue with the owner it reads from. Unpairing and disabling Mobile Access already close the socket.

- [ ] **Step 1: Failing tests:**
  - Attach, detach, snapshot, history and input pass for a task's CLI session, and are refused for an SDK session, a master session and a saved one of an archived task. SDK-only messages are still refused for a CLI session.
  - Input for an interrupted session is refused, and nothing reaches the process that a resume starts a moment later. Attach followed at once by detach leaves the phone detached.
  - `input frames keep their order`: 200 one-character `SESSION_INPUT` frames sent without waiting, with a task store whose reads take a random 0–5 ms, reach the PTY in order and read nothing from it.
  - A phone attached to terminal A gets A's `TERMINAL_OUTPUT` and `TERMINAL_GRID`, and nothing of terminal B. A local client still gets both.
  - After the session moves to master, or the phone is unpaired, it gets nothing more and its size is gone. The same for a snapshot and a history request that were waiting when it moved: they fail.
  - An attached phone gets `SESSION_EXITED` when the process ends by itself and when the desktop closes it.
  - `TERMINAL_RESYNC` reaches a phone that fell behind, and names only terminals it is still attached to and may see.
  - `SYSTEM_INFO` has `terminals: { version: 1 }`.
- [ ] **Step 2:** Implement. The broadcast filter asks for both, visible and attached. `drain` in `terminal-broadcaster.ts` puts each session through the same filter. `noteActivity` runs for every accepted phone message. Update tests that expect these messages to be refused.
- [ ] **Step 3:** Commit `feat(backend): let a phone use terminals`.

### Task 3.2: Start, resume, rename, close, restore

**Files:**
- Modify: `mobile-policy.ts`, `session-lifecycle.ts` (`assertMobileChatAccess`, `closeClientSession`), `packages/backend/src/handlers/session.ts`
- Test: `mobile-policy.test.ts`, `packages/backend/src/handlers/__tests__/session-sdk.test.ts`, `packages/backend/tests/services/session-history-restore.test.ts`

- [ ] **Step 1: Failing tests:**
  - `SESSION_CREATE` from a phone, guard and handler together: `mode: "cli"` with each agent type works, Pi included; `type: "shell"` works without a mode. `editor`, `shell`, `cwd` and `master` are refused as today. An agent without `mode` is refused, and so is `mode: "sdk"` for one without SDK support.
  - A phone's shell launch uses the machine's system shell (`systemShellPath`, as `SHELLS_LIST` reports it). With none found it fails with `No shell found on this machine`.
  - Resume, rename and close work for a CLI session from a phone, also one saved without a `mode`, and are refused for master.
  - `a terminal started from a phone gets its answers`: a process that asks for the cursor position and the background colour as its first output gets both, with no client attached yet and the phone's `terminalColors`.
  - Closing an agent terminal puts it into history; a phone can restore it and delete it. One that can't be restored answers `not-restorable`.
  - An unpaired phone is refused in each case.
- [ ] **Step 2:** Implement.
  - The guard's create branch splits in three: SDK agents as today, `mode: "cli"` with any `AgentType`, and `shell`. `supportsSdkMode` guards only the first.
  - `SESSION_RESUME`, `SESSION_CLOSE` and `SESSION_RENAME` leave `MOBILE_SCOPED_SESSION_WS_TYPES` for a set that accepts either kind of session. The SDK messages keep `isSessionMobileEligible`.
  - The handler fills in the shell path for a phone; `systemShellPath` becomes a dependency of the session handlers.
  - In the lifecycle, drop the `mode !== "sdk"` refusals; owner and pairing checks stay.
- [ ] **Step 3:** Commit `feat(backend): start and close terminals from a phone`.

### Task 3.3: Saved output at the phone's width

**Files:**
- Create: `packages/backend/src/services/terminal-history.ts`
- Modify: `packages/backend/src/services/task-store.ts` (`appendSessionOutput` caller and reader), `session-lifecycle.ts` (`readSessionHistory`, the append in `onData`), `handlers/session.ts`, `packages/shared/src/types/ws.ts`
- Test: `packages/backend/tests/services/terminal-history.test.ts`, `packages/backend/tests/services/task-store.test.ts`

**Interfaces — produces:**

```ts
// SessionHistoryPayload gains `fit?: TerminalGrid`: replay the log and return the screen at this size.
interface TerminalHistoryEntry { data: string; sequence: number; grid?: TerminalGrid; restart?: true }
/** For reading only: full-screen apps come out as plain lines, so live output can't continue on it. */
export function renderTerminalHistory(
    entries: readonly TerminalHistoryEntry[],
    fit: TerminalGrid,
    options: { scrollback: number },
): Promise<SessionHistoryResponse>;
```

Each log line gains `cols` and `rows`, the grid from `onData` (2.3). Old readers ignore them. A resume first appends a line `{ sequence, data: "", restart: true, cols, rows }` with the last sequence: there the rendering starts over from its own plain result, as the new process's terminal does.

The log keeps only its tail, so its start is best effort: when the first entry isn't sequence 1, drop text up to the first line break, BEL or escape character, across entries if the first has none. Modes set before the tail, such as scroll margins, are lost: an old full-screen picture can come out with lines in the wrong place. That is accepted for saved output, which is only for reading, and the log keeps its format. An app that switched to the alternate screen before the tail begins is replayed on the normal one, which draws the same picture.

- [ ] **Step 1: Failing tests:**
  - `output printed at 180 columns is readable at 54`: a 100-character line written at 180×50 comes back whole, wrapped, with no character lost, with the cursor after it, on it, and in a scroll region with origin mode on; a line redrawn with `\r` and `\x1b[2K` appears once.
  - `a size change in the middle is replayed`: entries at 180, then 54, using cursor addressing at each size, give the text a terminal of that history shows.
  - `lines without a size are replayed at 120×40`.
  - `a full-screen app's last screen` (alternate buffer) comes back wrapped at 54, with its colours and without switching the reader to the alternate buffer.
  - `lastSequence` is the last entry's. An empty log gives `{ data: "", lastSequence: 0 }`.
  - `a log that starts in the middle`: the first entry begins with the rest of a cut colour code; none of it shows as text. The same for a cut window title that ends in the second entry. Run it once through a real compaction in the task store.
  - `a resumed terminal keeps its older output readable`: lines printed at 180, resumed at 54, then new output. The snapshot has the old lines whole, and the new process's output below them.
  - `interrupted, resumed, interrupted again`: the first process ended on the alternate screen, the second printed plain lines. Both are readable, in order.
  - Without `fit`, `SESSION_HISTORY` returns exactly what it does today, also for a log with sizes.
- [ ] **Step 2:** Implement: replay in a `@xterm/headless` terminal, resizing when an entry's grid differs. Then write `CSI r`, `CSI ?6l`, `CSI 999;1H` and a line break, resize to `fit`, and serialize with 2,000 lines of scrollback. Without that fresh line, xterm cuts the line the cursor is on instead of wrapping it (checked). xterm doesn't reflow the alternate buffer: if it is active at the end, take the serialized text after `CSI ?1049h`, feed it to a second terminal's normal buffer at the original size, and do the same there (checked on 2026-12-23: text, colours and wrapping survive). Dispose the terminals. Reuse the 256 KB tail read.
- [ ] **Step 3:** Resume seeds the new process's terminal (`initialOutput`) with the same rendering at the size from `startGrid`, instead of the raw text. It renders before the launch's last checks; test that unpairing while it renders starts nothing. If the shared size changes while it renders, the process still starts at the rendered size and `started` applies the new one. `PtyManager` parses the seed whole; its 50,000-character limit applies only to the text it keeps. Test a rendering of 200,000 characters.
- [ ] **Step 4:** Backend suite passes. Commit `feat(backend): replay saved terminal output at a phone's width`.
