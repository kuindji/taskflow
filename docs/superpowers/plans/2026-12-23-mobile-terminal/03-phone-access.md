# Section 3: phone access in the backend

After this section a phone can do everything the app will need, provable over the socket. The app doesn't change.

### Task 3.1: Terminal messages and delivery

**Files:**
- Modify: `packages/backend/src/ws/mobile-policy.ts`, `packages/backend/src/ws/server.ts`, `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/src/ws/mobile-policy.test.ts`, `packages/backend/src/ws/auth.mobile.test.ts`

**Interfaces:**
- Consumes: `TerminalViewers.isAttached`, `noteActivity` (2.2).
- Produces:

```ts
// session-lifecycle.ts. A boolean at once for a live PTY, from memory; a promise only for a saved one.
isTerminalMobileEligible(sessionId: string): boolean | Promise<boolean>;
// MobileWsGuardDeps gains the same function.
createMobileBroadcastFilter(
    isSessionVisible: (sessionId: string) => boolean,
    isTerminalAttached: (clientId: string, sessionId: string) => boolean,
): (event: WsEvent, client: { clientId: string }) => boolean;
```

Eligible: a CLI session, live or saved, whose owner is an active task or an existing project that isn't being removed. Never master, never SDK.

- [ ] **Step 1: Failing tests:**
  - Attach, detach, snapshot, history, input and resize pass for a task's CLI session, and are refused for an SDK session, a master session and an archived task's. SDK-only messages are still refused for a CLI session.
  - `input frames keep their order`: 200 one-character `SESSION_INPUT` frames sent without waiting, with a task store whose reads take a random 0–5 ms, reach the PTY in order.
  - A phone attached to terminal A gets A's `TERMINAL_OUTPUT` and `TERMINAL_GRID`, and nothing of terminal B. A local client still gets both.
  - After the session moves to master, or the phone is unpaired, it gets nothing more and its size is gone.
  - An attached phone gets `SESSION_EXITED` when the process ends by itself and when the desktop closes it.
  - `TERMINAL_RESYNC` reaches a phone that fell behind.
- [ ] **Step 2:** Implement. The guard awaits only when the result is a promise. `noteActivity` runs for every accepted phone message. Update tests that expect these messages to be refused.
- [ ] **Step 3:** Commit `feat(backend): let a phone use terminals`.

### Task 3.2: Start, resume, rename, close, restore

**Files:**
- Modify: `mobile-policy.ts`, `session-lifecycle.ts` (`assertMobileChatAccess`, `closeClientSession`), `packages/backend/src/handlers/session.ts`
- Test: `mobile-policy.test.ts`, `packages/backend/src/handlers/__tests__/session-sdk.test.ts`, `packages/backend/tests/services/session-history-restore.test.ts`

- [ ] **Step 1: Failing tests:**
  - `SESSION_CREATE` from a phone: `mode: "cli"` with each agent type works, Pi included; `type: "shell"` works without a mode. `editor`, `shell`, `cwd` and `master` are refused as today. An agent without `mode` is refused.
  - A phone's shell launch uses the machine's system shell (`systemShellPath`, as `SHELLS_LIST` reports it). With none found it fails with `No shell found on this machine`.
  - Resume, rename and close work for a CLI session from a phone, and are refused for master.
  - Closing an agent terminal puts it into history; a phone can restore it and delete it. One that can't be restored answers `not-restorable`.
  - An unpaired phone is refused in each case.
- [ ] **Step 2:** Implement by dropping the `mode !== "sdk"` refusals; owner and pairing checks stay. Commit `feat(backend): start and close terminals from a phone`.

### Task 3.3: Saved output at the phone's width

**Files:**
- Create: `packages/backend/src/services/terminal-history.ts`
- Modify: `packages/backend/src/services/task-store.ts` (`appendSessionOutput` caller and reader), `session-lifecycle.ts` (`readSessionHistory`, the append in `onData`), `handlers/session.ts`, `packages/shared/src/types/ws.ts`
- Test: `packages/backend/tests/services/terminal-history.test.ts`, `packages/backend/tests/services/task-store.test.ts`

**Interfaces — produces:**

```ts
// SessionHistoryPayload gains `fit?: TerminalGrid`: replay the log and return the screen at this size.
interface TerminalHistoryEntry { data: string; sequence: number; grid?: TerminalGrid }
export function renderTerminalHistory(
    entries: readonly TerminalHistoryEntry[],
    fit: TerminalGrid,
    options: { scrollback: number },
): Promise<SessionHistoryResponse>;
```

Each log line gains `cols` and `rows`, the grid the output was printed at. Old readers ignore them.

- [ ] **Step 1: Failing tests:**
  - `output printed at 180 columns is readable at 54`: a 100-character line written at 180×50 comes back whole, wrapped, with no character lost; a line redrawn with `\r` and `\x1b[2K` appears once.
  - `a size change in the middle is replayed`: entries at 180, then 54, using cursor addressing at each size, give the text a terminal of that history shows.
  - `lines without a size are replayed at 120×40`.
  - `a full-screen app's last screen` (alternate buffer) comes back as plain lines at their original width, wrapped, because xterm doesn't reflow that buffer.
  - `lastSequence` is the last entry's. An empty log gives `{ data: "", lastSequence: 0 }`.
  - Without `fit`, `SESSION_HISTORY` returns exactly what it does today, also for a log with sizes.
- [ ] **Step 2:** Implement: replay in a `@xterm/headless` terminal, resizing when an entry's grid differs, then resize to `fit` and serialize with 2,000 lines of scrollback. Dispose the terminal. Reuse the 256 KB tail read.
- [ ] **Step 3:** Backend suite passes. Commit `feat(backend): replay saved terminal output at a phone's width`.
