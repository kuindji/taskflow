# Section 2: one size per terminal

Works on its own: desktop and TUI share a terminal's size after this section, with no phone involved.

### Task 2.1: Shared types and the attachment logic

**Files:**
- Modify: `packages/shared/src/constants.ts`, `packages/shared/src/types/ws.ts`, `packages/shared/src/index.ts`
- Move: `createTerminalAttachment` and its tests from `packages/ui/src/components/panes/terminal/terminal-attachment.ts` to `packages/shared/src/utils/terminal-attachment.ts`. `subscribeTerminalRecovery` stays in the UI.

**Interfaces — produces:**

```ts
MSG.TERMINAL_ATTACH = "terminal:attach"; MSG.TERMINAL_DETACH = "terminal:detach"; MSG.TERMINAL_GRID = "terminal:grid";

interface TerminalGrid { cols: number; rows: number }
/** Without a size the client is attached but not showing the terminal. */
interface TerminalAttachPayload { sessionId: string; cols?: number; rows?: number }
interface TerminalAttachResponse { grid: TerminalGrid | null } // null: no live PTY
interface TerminalDetachPayload { sessionId: string }
interface TerminalGridEvent extends TerminalGrid { sessionId: string }
// SessionInputPayload gains `reply?: true`: an automatic answer of the terminal, not typing.
// SessionSnapshotPayload gains `scrollback?: number` (lines).
// SessionSnapshotResponse gains `grid?: TerminalGrid` (absent from older backends).
```

- [ ] Add the types, move the code, run the moved tests and `bun run typecheck`. Commit `refactor: share the terminal attachment logic`.

### Task 2.2: Who shows a terminal

**Files:**
- Create: `packages/backend/src/services/terminal-viewers.ts`
- Test: `packages/backend/tests/services/terminal-viewers.test.ts`

**Interfaces — produces:**

```ts
interface TerminalViewerClient { clientId: string; mobile: boolean }
interface TerminalViewersDeps {
    gridOf(sessionId: string): TerminalGrid | null;
    /** Resizes the PTY and tells the clients. Called only when the grid changes. */
    applyGrid(sessionId: string, grid: TerminalGrid): void;
    now?(): number;
    schedule?(callback: () => void, ms: number): () => void;
}
interface TerminalViewers {
    attach(client: TerminalViewerClient, sessionId: string, size: TerminalGrid | null): TerminalGrid | null;
    detach(clientId: string, sessionId: string): void;
    /** A new process runs under this id: give it the shared grid. */
    refresh(sessionId: string): void;
    /** Any message from a phone. */
    noteActivity(clientId: string): void;
    disconnect(clientId: string): void;
    isAttached(clientId: string, sessionId: string): boolean;
    acceptsReply(clientId: string, sessionId: string): boolean;
}
export const PHONE_SILENCE_MS = 35_000;
export function createTerminalViewers(deps: TerminalViewersDeps): TerminalViewers;
```

- [ ] **Step 1: Failing tests**, with an injected clock:
  - `the smallest cols and rows win`: 180×50 and 54×60 give 54×50.
  - `a viewer that leaves gives the size back`: detach and disconnect both return to 180×50, once each.
  - `without sizes the last grid stays`: the only sized viewer becomes hidden (`size: null`); `applyGrid` is not called.
  - `a silent phone loses its size after 35 s and gets it back with its next message`; a silent desktop doesn't.
  - `a phone answers instead of the desktop`: desktop attached first, then a phone with a size: `acceptsReply` is false for the desktop, true for the phone. After the phone detaches or falls silent, the desktop's is true again.
  - `only the first of two phones answers`, and the second takes over when the first leaves.
  - `a desktop that never attached may answer when no phone is attached` (older clients).
  - `refresh applies the shared grid to a new process` whose own grid is 80×24.
  - `an invalid size is refused`: NaN, 0, negative, non-integer or above 1000 throws `Invalid terminal size`.
- [ ] **Step 2:** Implement, tests pass, commit `feat(backend): track who shows a terminal`.

### Task 2.3: Wire it in

**Files:**
- Modify: `packages/backend/src/handlers/session.ts`, `packages/backend/src/services/pty-manager.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/tests/handlers/session.test.ts`, `packages/backend/tests/services/pty-manager-snapshot.test.ts`

**Interfaces — produces:** `PtyManager.getGrid(id: string): TerminalGrid | null`; `PtyManager.getSnapshot(id: string, options?: { scrollback?: number })`, whose response has `grid`; `SessionHandlerDeps.terminalViewers: TerminalViewers`.

- [ ] **Step 1: Failing tests:**
  - `TERMINAL_RESIZE` from two clients leaves the PTY at the smaller size and broadcasts one `TERMINAL_GRID` per change.
  - `TERMINAL_ATTACH` returns the resulting grid, and `null` for a session without a PTY. It refuses SDK sessions with the existing PTY error.
  - `SESSION_INPUT` with `reply: true` from a client that may not answer writes nothing and returns `{ success: true }`; without `reply` it always writes.
  - A closed socket gives the size back.
  - `SESSION_RESUME` applies the grid of the clients already attached.
  - A snapshot with `scrollback: 10` of 100 printed lines has the screen plus 10 lines; without it, all of them. `grid` equals the PTY's.
- [ ] **Step 2:** Implement. `TERMINAL_RESIZE` becomes `attach` with a size. `server.onDisconnect` calls `disconnect`. `applyGrid` calls `ptyManager.resize`, then broadcasts. Create and resume call `refresh`.
- [ ] **Step 3:** Backend suite (see `chain.md`) passes. Commit `feat(backend): size a terminal to its smallest viewer`.

### Task 2.4: Desktop

**Files:**
- Create: `packages/ui/src/components/panes/terminal/terminal-grid.ts`
- Modify: `terminal-lifecycle.ts`, `terminal-utils.ts` (`fitTerminal`), `packages/ui/src/components/panes/TerminalPane.tsx`, `packages/ui/src/stores/session-store.ts` (`resizeTerminal`, `sendInput`)
- Test: `packages/ui/src/components/panes/terminal/terminal-grid.test.ts`, `terminal-lifecycle.test.ts`

**Interfaces — produces:**

```ts
/** Per terminal: its pane's own size and the shared grid. `draw` is what xterm must be. */
interface TerminalSizing {
    setOwn(size: TerminalGrid): void;
    setShared(grid: TerminalGrid | null): void;
    own(): TerminalGrid | null;
    draw(): TerminalGrid | null;
    /** The shared grid is smaller than the pane. */
    limited(): boolean;
}
export function createTerminalSizing(): TerminalSizing;
```

`draw` is `own` limited on each axis by `shared`; `own` alone when `shared` is null.

- [ ] **Step 1: Failing tests** for `createTerminalSizing`:
  - `the pane's own size is never the shared one`: own 180×50, shared 54×40, so draw is 54×40 and own stays 180×50.
  - `a pane that shrinks redraws at once`: own becomes 40×50, draw 40×40 before the backend answers.
  - `a backend without attach`: shared null, draw is own.
- [ ] **Step 2: Lifecycle.** Attach when the terminal is created and again on reconnect, detach in `destroyTerminal`. A hidden tab attaches without a size. Handle `TERMINAL_GRID` for the session's own backend, and `grid` in a snapshot before its data is written. An attach that fails leaves `shared` null. `lastTerminalSize` keeps the own size.
- [ ] **Step 3: Replies.** xterm fires `_core.coreService.onUserInput` immediately before `onData` for typing, pastes and mouse reports, and not for automatic replies. `onData` without it is sent with `reply: true`. Test with a real xterm: writing `\x1b[6n` gives one input with `reply`, `term.input("a", true)` one without.
- [ ] **Step 4: Pane.** `fitTerminal` measures and calls `setOwn`; the resize sent is `own`. While `limited()`, the terminal sits at the top left and a muted line in the free space says "Sized for another device".
- [ ] **Step 5:** UI tests one file at a time, typecheck. In a sandbox (see the handoff), open one terminal in two browser windows of different widths: both show the smaller grid, and closing the small one widens the other. Commit `feat(ui): draw a terminal at its shared size`.

### Task 2.5: TUI

**Files:** Modify `packages/tui/src/opentui/session-bridge.ts`; test `session-bridge.test.ts`

- [ ] **Step 1: Failing tests:** `setActive(true, 100, 30)` sends 100×30; a `TERMINAL_GRID` of 54×20 sizes the renderable to 54×20 and sends nothing; `setActive(false)` attaches without a size; `destroy` detaches; data with source `"response"` is sent with `reply: true`; a failed attach keeps today's behaviour.
- [ ] **Step 2:** Implement. The own size comes only from `setActive`; `onTerminalResize`, which also fires for the shared grid, no longer sends. Commit `feat(tui): draw a terminal at its shared size`.
