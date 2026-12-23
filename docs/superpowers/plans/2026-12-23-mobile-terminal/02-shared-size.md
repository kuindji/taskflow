# Section 2: one size per terminal

Works on its own: desktop and TUI share a terminal's size after this section, with no phone involved.

Two rules carry this section:

- **A size change has a place in the output.** Everything the PTY printed before it is parsed at the old size, by the backend and by every client. Bytes the app wrote before it noticed the resize still come after; every terminal has that, and apps redraw.
- **Once a phone has been attached to a process, the backend's own terminal answers its queries until it ends.** Clients' answers are dropped. It is always running and never behind, so the phone, a locked Mac and older desktops don't matter. It doesn't hand back when the phone leaves: a desktop that was asleep would answer old questions then.

### Task 2.1: Shared types and the attachment logic

**Files:**
- Modify: `packages/shared/src/constants.ts`, `packages/shared/src/types/ws.ts`, `packages/shared/src/index.ts`
- Move: `createTerminalAttachment` and its tests from `packages/ui/src/components/panes/terminal/terminal-attachment.ts` to `packages/shared/src/utils/terminal-attachment.ts`. `subscribeTerminalRecovery` stays in the UI.

**Interfaces — produces:**

```ts
MSG.TERMINAL_ATTACH = "terminal:attach"; MSG.TERMINAL_DETACH = "terminal:detach"; MSG.TERMINAL_GRID = "terminal:grid";

interface TerminalGrid { cols: number; rows: number }
/** Attaches the client or updates it. Without a size it is attached but not showing the terminal. */
interface TerminalAttachPayload { sessionId: string; cols?: number; rows?: number; colors?: ThemeColors }
interface TerminalAttachResponse { grid: TerminalGrid | null } // null: no live PTY
interface TerminalDetachPayload { sessionId: string }
/** Applies after the output numbered `sequence`. `revision` goes up by one with every change. */
interface TerminalGridEvent extends TerminalGrid { sessionId: string; sequence: number; revision: number }
// SessionSnapshotPayload gains `scrollback?: number` (lines).
// SessionSnapshotResponse gains `grid?: TerminalGrid & { revision: number }` (absent from older backends).
// SessionCreatePayload, SessionResumePayload and ClosedChatRestorePayload gain `terminalColors?: ThemeColors`: what the caller will draw with.
// SessionInputPayload gains `typed?: true`: a key press that has the form of an automatic reply.
// SystemInfo gains `terminals?: { version: 1 }`: phones can use terminals here. Set it in section 3.

// createTerminalAttachment: `writer` gains setGrid, the result gains receiveGrid.
writer: { write(data: string): void; setGrid(grid: TerminalGrid): void; flush(): Promise<void> };
receiveGrid(event: TerminalGridEvent): void;
```

- [ ] **Step 1:** Add the types and move the code; the moved tests pass.
- [ ] **Step 2: Failing tests** for the grid in the attachment, with a writer that records calls in order:
  - `a size change keeps its place`: output 1, grid, output 2 arrive live; the writer gets them in that order.
  - `a snapshot's grid is set before its text`.
  - `a size change during loading`: a snapshot of sequence 5 at 180 columns, revision 2. Grid events received meanwhile, both at sequence 5: revision 1 is ignored, revision 3 with 54 columns applies. The writer gets 180, the snapshot, 54, then output 6.
  - `a snapshot without a grid` (older backend) never calls `setGrid`.
  - `a live terminal waits for its snapshot`: once an attach has returned a grid, an empty snapshot is asked for again after 1 second, up to three times, with the old screen left in place. Only then, or on an older backend, does it use `SESSION_HISTORY`, whose raw text has no sizes. The attachment gets this as `deps.isLive(): boolean`. The TUI's own catch-up code does the same.
- [ ] **Step 3:** Implement, `bun run typecheck`, commit `refactor: share the terminal attachment logic`.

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
    /** A phone attached, or the colours to answer with changed. */
    applyAnswering(sessionId: string, colors: ThemeColors | null): void;
    now?(): number;
    schedule?(callback: () => void, ms: number): () => void;
}
interface TerminalViewers {
    attach(client: TerminalViewerClient, sessionId: string, size: TerminalGrid | null): TerminalGrid | null;
    detach(clientId: string, sessionId: string): void;
    /** TERMINAL_RESIZE of a client that doesn't know `attach`. */
    legacyResize(sessionId: string, size: TerminalGrid): void;
    /** The colours a client draws with; kept until it disconnects. */
    setColors(clientId: string, colors: ThemeColors): void;
    /** The grid a process would start with now. Changes nothing. */
    startGrid(sessionId: string, requested: Partial<TerminalGrid>): Partial<TerminalGrid>;
    /** Just before a process starts: attaches a phone that asked for it. */
    starting(sessionId: string, caller?: TerminalViewerClient): void;
    /** The process runs: applies who answers, and the shared grid if it changed since `startGrid`. */
    started(sessionId: string): void;
    /** The process ended or couldn't start: phones have to attach again to see the next one. */
    ended(sessionId: string): void;
    /** Any message from a phone. */
    noteActivity(clientId: string): void;
    disconnect(clientId: string): void;
    /** The session is no longer a phone's to see. */
    evictPhones(sessionId: string): void;
    isAttached(clientId: string, sessionId: string): boolean;
}
export const PHONE_SILENCE_MS = 35_000;
export function createTerminalViewers(deps: TerminalViewersDeps): TerminalViewers;
```

- [ ] **Step 1: Failing tests**, with an injected clock:
  - `the smallest cols and rows win`: 180×50 and 54×60 give 54×50.
  - `a viewer that leaves gives the size back`: detach and disconnect both return to 180×50, once each.
  - `without sizes the last grid stays`: the only sized viewer becomes hidden (`size: null`); `applyGrid` is not called.
  - `a silent phone counts as gone after 35 s and is back with its next message`. A silent desktop doesn't lapse.
  - `applyAnswering` is called when the first phone attaches, with or without a size, and never for desktops alone. The colours are the phone's; when no phone is attached, those of the client that attached last. A client without colours never replaces known ones with null.
  - `a new process starts at the shared grid`: `startGrid` with a desktop attached at 180×50 and 80×24 requested returns 180×50. With nobody attached it returns what was requested.
  - `a phone that starts a terminal is attached from the start`: after `starting` with a phone and `started`, answering has that phone's colours. Without an `attach` of its own it lapses after 35 s, even if the phone is active.
  - `an ended phone screen doesn't follow the next process`: after `ended`, a phone that keeps sending heartbeats is no longer attached, and `startGrid` for the same id ignores its size. Desktops stay attached.
  - `an older desktop still sets the size when nobody is attached`: the last `legacyResize` applies at once. While a sized viewer is attached it is only remembered, and applied when the last one leaves.
  - `an invalid size is refused`: NaN, 0, negative, non-integer or above 1000 throws `Invalid terminal size`.
- [ ] **Step 2:** Implement, tests pass, commit `feat(backend): track who shows a terminal`.

### Task 2.3: The PTY's size and its queries

**Files:**
- Create: `packages/backend/src/services/terminal-queries.ts`
- Modify: `packages/backend/src/services/pty-manager.ts`
- Test: `packages/backend/tests/services/terminal-queries.test.ts`, `packages/backend/tests/services/pty-manager-snapshot.test.ts`

**Interfaces — produces:**

```ts
type ReplyKind = "cursor" | "status" | "attributes" | "mode" | "setting" | "color";
/** `data` split into complete control sequences, or null when it holds anything else. `kind` is null for one the backend doesn't answer. */
export function splitReplies(data: string): { text: string; kind: ReplyKind | null }[] | null;

// PtyManager
getGrid(id: string): TerminalGrid | null;
resize(id: string, grid: TerminalGrid): number | null; // the sequence it applies after
/** From now until the process ends, the backend answers. Call again to change the colours. */
answerQueries(id: string, colors: ThemeColors | null): void;
/** `trusted`: never treated as an automatic reply. */
writeFromClient(id: string, data: string, trusted: boolean): void;
getSnapshot(id: string, options?: { scrollback?: number }): Promise<SessionSnapshotResponse>; // with `grid`
// SpawnOptions.onData gains a third argument: the grid the data was printed at.
```

How it works:

- **Resize:** flush the batcher, resize the PTY, then queue the headless resize behind the parser with an empty write and its callback. Data that comes later is parsed after it.
- **Queries:** `@xterm/headless` 's `onData` gives the answers to cursor, status, attributes, mode and setting queries. Checked on 2026-12-23: it answers `CSI 6n`, `?6n`, `5n`, `c`, `>c`, `?…$p` and `DCS $q`. It doesn't answer colours, so OSC 4, 10, 11 and 12 get a handler that answers `?` in xterm's format (`rgb:rrrr/gggg/bbbb`, ended by ST), several in one sequence included. Values come from what the app set itself (OSC 4/10/11/12, undone by 104/110/111/112), then `colors`, then for palette entries 16–255 the standard xterm cube and greys.
- **Before a phone attaches** nothing changes: clients answer and everything passes. The backend only remembers which kinds were asked in the last 2 seconds.
- **From then on** the backend writes the answers to the PTY and `writeFromClient` drops clients' replies. One exception, for replies already on their way at the switch: each query from the 2 seconds before it lets one reply of its kind through, until 2 seconds after it.
- **Input that isn't a reply is never dropped.** Shift+F3 sends `CSI 1;2R`, the form of a cursor report. Everything from a phone is trusted, because its view sends no replies. The new desktop and TUI mark such a key as `typed`. On an older desktop, F3 with a modifier does nothing in a terminal a phone has used; that is accepted.
- Each sequence in a message is judged on its own: the TUI sends all replies of one write together. Kinds the backend doesn't answer (kitty keyboard, focus reports `CSI I` / `CSI O`) pass.
- The kitty keyboard query stays unanswered by the backend on purpose. The desktop doesn't answer it either, so apps use normal keys, which are the ones the phone sends.
- Replies the parser gives while restored output is fed are ignored.

- [ ] **Step 1: Failing tests** (real headless terminal, fake PTY, delayed `write` where order matters):
  - `output before a resize is parsed at the old size`: at 20 columns, 20 characters plus one, resize to 10, then `CSI 5;10H X`, all before the parser runs. The screen has the first line wrapped at 20 and X in column 10.
  - `onData` gets the old grid for output flushed by the resize and the new one after.
  - `the backend answers once`: after `answerQueries`, `CSI 6n` writes one cursor report to the PTY; the same report from a client writes nothing.
  - `a reply already on its way at the switch still counts`: the query was parsed before `answerQueries`, the client's report after it gets through, a second one doesn't. After 2 seconds none does.
  - `a desktop that wakes up late stays silent`: old reports that arrive long after the phone left write nothing, also while a new query was just answered.
  - `a key that looks like a reply gets through` when trusted.
  - `without a phone every client reply passes`, as today, two desktops included.
  - Colours: OSC 11 `?` answers with the given background; palette entry 42 with `rgb:0000/d7d7/8787`; a background the app set itself is what it gets back, and the given one after OSC 111. Without colours OSC 11 gets no answer.
  - `splitReplies`: each reply above has its kind; a cursor report followed by `CSI ?1u` gives both, and only the second reaches the PTY; `a`, and a report followed by `a`, give null.
  - A snapshot with `scrollback: 10` of 100 printed lines has the screen plus 10 lines; without it, all of them. `grid` is the one the screen was parsed at.
- [ ] **Step 2:** Implement, commit `feat(backend): keep a resize in order and answer queries`.

### Task 2.4: Wire it in

**Files:**
- Modify: `packages/backend/src/handlers/session.ts`, `packages/backend/src/services/session-lifecycle.ts` (the one `ptyManager.spawn` call), `packages/backend/src/index.ts`
- Test: `packages/backend/tests/handlers/session.test.ts`

`applyGrid` calls `ptyManager.resize`, then broadcasts `TERMINAL_GRID` with the sequence it returned. `SESSION_INPUT` uses `writeFromClient`, trusted for phones and for `typed`. The create, resume and restore handlers pass `terminalColors` to `setColors` for the calling client, so no other signature changes. `ended` is called after the last output and `SESSION_EXITED` were sent. `server.onDisconnect` calls `disconnect`. `starting` and `started` go around the spawn call itself, so create, resume, restore from Chats and resume after a restart all get them. `starting`, the spawn and `started` run without an `await` between them, after the launch's last checks (cancelled, owner removed, unpaired). A spawn that throws calls `ended`.

- [ ] **Step 1: Failing tests:**
  - Two attached clients leave the PTY at the smaller size, with one `TERMINAL_GRID` per change, sent after the output that came before it.
  - `TERMINAL_ATTACH` returns the resulting grid, and `null` for a session without a PTY; that client still counts when the process starts. It refuses SDK sessions with the existing PTY error.
  - `TERMINAL_RESIZE` from a client that never attached works as today, and not while another client is attached with a size.
  - A closed socket gives the size back.
  - A phone stays on the exit screen while a desktop restores the same session: the new process runs at the desktop's size, and the phone gets none of its output.
  - Resume, restore and resume after a restart each start at the grid of the clients already attached.
- [ ] **Step 2:** Implement. Backend suite (see `chain.md`) passes. Commit `feat(backend): size a terminal to its smallest viewer`.

### Task 2.5: Desktop

**Files:**
- Create: `packages/ui/src/components/panes/terminal/terminal-grid.ts`
- Modify: `terminal-lifecycle.ts`, `terminal-utils.ts` (`fitTerminal`), `terminal-attachment.ts` (`subscribeTerminalRecovery`), `packages/ui/src/lib/time-budgeted-writer.ts`, `packages/ui/src/components/panes/TerminalPane.tsx`, `packages/ui/src/stores/session-store.ts` (`resizeTerminal`)
- Test: `packages/ui/src/components/panes/terminal/terminal-grid.test.ts`, `terminal-lifecycle.test.ts`, `packages/ui/src/lib/time-budgeted-writer.test.ts`

**Interfaces — produces:**

```ts
/** Per terminal: its pane's own size and the shared grid. */
interface TerminalSizing {
    setOwn(size: TerminalGrid): void;
    setShared(grid: TerminalGrid | null): void;
    own(): TerminalGrid | null;
    /** What xterm must be: the shared grid once known, else the own size. */
    draw(): TerminalGrid | null;
    /** The shared grid is smaller than the pane on either axis. */
    limited(): boolean;
}
export function createTerminalSizing(): TerminalSizing;
// TimeBudgetedWriter gains
setGrid(apply: () => void): void; // runs after what was written before it is parsed, and before what follows
```

xterm never changes size ahead of the backend: a pane that shrinks is clipped for one round trip.

- [ ] **Step 1: Failing tests:**
  - Sizing: own 180×50 and shared 54×40 draw 54×40 and own stays 180×50; own changing to 40×50 still draws 54×40 until the shared grid changes; with shared null, draw is own.
  - Writer: text, `setGrid`, text with a real xterm and frames held back. The first text wraps at the old width, the second at the new.
- [ ] **Step 2: Lifecycle.** Attach when the terminal is created, before the snapshot, and detach in `destroyTerminal`. A size change is another attach; a hidden tab attaches without a size. Handle `TERMINAL_GRID` for the session's own backend through `receiveGrid`. An attach that fails (older backend) leaves shared null and sends `TERMINAL_RESIZE`, as today. `lastTerminalSize` keeps the own size.
- [ ] **Step 3: Reconnect.** Before `reconnect()`, attach again with `own()`, or without a size when hidden. Never `term.cols`. Test: narrowed to 54, connection lost and back, phone gone: the pane is at 180 again.
- [ ] **Step 4: Colours and F3.** Attach sends the theme's `ThemeColors`; a theme change attaches again. xterm's public `onKey` fires before `onData` for a key press: when its key looks like a cursor report, the `onData` that follows is sent with `typed: true`. Test with a real xterm and Shift+F3.
- [ ] **Step 5: Pane.** `fitTerminal` measures and calls `setOwn`. While `limited()`, the terminal sits at the top left and a muted line in the free space says "Sized for another device".
- [ ] **Step 6:** UI tests one file at a time, typecheck. In a sandbox (see the handoff), open one terminal in two browser windows of different widths: both show the smaller grid, and closing the small one widens the other. Commit `feat(ui): draw a terminal at its shared size`.

### Task 2.6: TUI

**Files:** Modify `packages/tui/src/opentui/session-bridge.ts`, `packages/tui/src/opentui/app.ts`; test `session-bridge.test.ts`

**Interfaces — produces:** `SessionBridge.reconnect(): Promise<void>`: attaches with the last `setActive` size, or without one when inactive, then loads the screen. The bridge's existing `attach()` only loads the screen and stays what a resync uses.

- [ ] **Step 1: Failing tests:** `setActive(true, 100, 30)` attaches with 100×30; a `TERMINAL_GRID` of 54×20 sizes the renderable to 54×20 and sends nothing; `setActive(false)` attaches without a size; `destroy` detaches; `reconnect` while narrowed sends 100×30; a resync sends no size; Shift+F3 (source `"input"`) is sent with `typed: true`; a failed attach keeps today's behaviour. The bridge has its own catch-up code: a snapshot's grid is set before its text, and a grid event received meanwhile applies only if its revision is newer, after the output it belongs to.
- [ ] **Step 2:** Implement. Setting the renderable's width only asks for a layout, so the next bytes would be parsed at the old size. `SessionTerminalRenderable` gets a method that calls its protected `onResize` at once; test a grid followed by output with no frame rendered in between, also on a hidden tab. The own size comes only from `setActive`; `onTerminalResize`, which also fires for the shared grid, no longer sends. Every reconnect path in `app.ts` and its hosts calls `reconnect`. Commit `feat(tui): draw a terminal at its shared size`.
