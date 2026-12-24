# Section 4: the live terminal screen

### Task 4.1: Keys and paste

**Files:**
- Create: `packages/mobile/src/lib/terminal-input.ts` (port of `packages/client-runtime/src/mobileTerminalInput.ts`)
- Test: `packages/mobile/src/lib/terminal-input.test.ts`

**Interfaces — produces:**

```ts
export type TerminalModifier = "ctrl" | "meta";
export function applyModifier(data: string, modifier: TerminalModifier): string;
export function isPasteChord(data: string, modifier: TerminalModifier, platform: string): boolean;
export function encodeTerminalPaste(text: string, bracketed: boolean): string;
export interface TerminalKey { id: string; label: string; accessibilityLabel: string; data?: string; modifier?: TerminalModifier }
export function terminalKeys(platform: string): readonly TerminalKey[];
```

Not ported: write chunking and the paste session. Our socket takes a whole paste in one message.

- [ ] **Step 1: Failing tests:**
  - ctrl+c is `\x03`, ctrl+[ is `\x1b`, alt+b is `\x1bb`, ctrl+↑ is `\x1b[1;5A`.
  - `a multi-line paste stays one paste`: `encodeTerminalPaste("a\nb", true)` is `"\x1b[200~a\rb\x1b[201~"`; unbracketed it is `"a\rb"`.
  - `a paste can't end the paste early`: text with `\x1b[201~` in it has its escape characters replaced.
  - Keys in order: esc, ctrl, then cmd (`darwin`) or alt, tab, shift+tab `\x1b[Z`, newline `\x1b\r`, ↑ ↓ ← →, `~ | / -`. The platform is the machine's, from `SYSTEM_INFO`.
- [ ] **Step 2:** Implement, commit `feat(mobile): terminal keys and paste`.

### Task 4.2: The controller

**Files:**
- Create: `packages/mobile/src/terminal/terminal-controller.ts`
- Test: `packages/mobile/src/terminal/terminal-controller.test.ts`

**Interfaces:**
- Consumes: `createTerminalAttachment` (2.1), the messages of 2.1, `SdkTransport`, `useConnection().readyEpoch` and `isReady` as `useClosedChats` uses them.
- Produces:

```ts
export type TerminalStatus = "loading" | "live" | "reconnecting" | "ended" | "failed";
export interface TerminalController {
    /** On screen, not covered, app not in the background. False detaches. */
    setShown(shown: boolean): void;
    /** The ready epoch while the connection can be used, else 0. A socket alone isn't enough: requests are refused until the handshake is done. */
    setConnection(readyEpoch: number): void;
    /** What fits on this device, from the native view. */
    setSize(size: TerminalGrid): void;
    input(data: string): void;
    /** One paste. Input that comes after it waits for it. */
    paste(text: string | Promise<string>): void;
    /** The colours changed: tell the backend. */
    setColors(colors: ThemeColors): void;
    retry(): void;
    dispose(): void;
}
export function createTerminalController(deps: {
    sessionId: string;
    transport: SdkTransport;
    colors: ThemeColors;
    view: Pick<TerminalViewHandle, "writeOutput" | "setGrid" | "isBracketedPaste">;
    onStatus(status: TerminalStatus): void;
}): TerminalController;
```

Rules:

- Every attach starts with a new `createTerminalAttachment`, so no sequence number of an earlier process or connection is ever compared with a new one. Whatever an earlier attach still has pending is ignored when it settles.
- There is no fallback to `SESSION_HISTORY` here: live output can't continue on a rendered log. The snapshot covers everything before it and later output is kept, so the only case is a screen that isn't ready yet (a resumed session still loading). Ask again after 1 second, three times, then `failed`.

- [ ] **Step 1: Failing tests** with a fake transport:
  - Nothing is requested until it is shown and has a size. Then: attach with the size and colours, a snapshot with `scrollback: 2000`, and the first write has `reset: true`.
  - `the grid reaches the view before the screen does`.
  - `hiding detaches at once`, before any other request. Showing again attaches and loads a new snapshot.
  - `a lost connection`: with `setConnection(0)` it is `reconnecting` at once and input is dropped, not queued. A new epoch attaches, once, and typing works once the snapshot is in. Tested with the app's real gated transport: the socket opens, nothing is sent until the handshake is accepted.
  - `a wake on the same socket`: hidden and shown again with the same epoch attaches again. If that request fails because the connection was lost, it waits for the next epoch.
  - A snapshot that arrives after hiding, or after a newer attach, writes nothing.
  - A gap in the sequence or a `TERMINAL_RESYNC` reloads the snapshot. Three empty snapshots in a row give `failed`.
  - Input keeps its order.
  - `a key typed during a paste comes after it`: the text and `isBracketedPaste` are still pending when `x` is typed; the backend gets the paste as one message, then `x`.
  - `a paste never reaches another terminal`: hiding, losing the connection or the process ending while it is pending drops it and the input behind it.
  - `SESSION_EXITED` writes the exit line, sets `ended`, stops input and drops a pending paste. Nothing written later reaches that screen, also when the same session is restored elsewhere. A later detach error is ignored.
  - An attach that is refused gives `failed`, and `retry` starts over.
- [ ] **Step 2:** Implement, commit `feat(mobile): terminal controller`.

### Task 4.3: The screen

**Files:**
- Create: `packages/mobile/src/terminal/TerminalScreen.tsx`, `packages/mobile/src/terminal/TerminalKeyBar.tsx`, `packages/mobile/src/terminal/use-terminal-shown.ts`
- Modify: `packages/mobile/src/session/SessionScreen.tsx`, `packages/mobile/src/native/preferences.ts`, `packages/mobile/src/theme/theme.ts` if a colour is missing
- Delete: `packages/mobile/src/session/CliSessionCard.tsx`, `cliCardText` and `cliActivityLabel` with their tests, if nothing else uses them
- Test: `packages/mobile/src/terminal/TerminalScreen.test.tsx`

**Interfaces — produces:** `loadTerminalFontSize(): Promise<number>`, `saveTerminalFontSize(size: number): Promise<void>`; sizes 8–20, step 1, default 12.

- [ ] **Step 1: Failing tests** with `TerminalView` mocked: opening doesn't raise the keyboard; a tap on the keyboard button does; ctrl stays lit until the next key, then clears; paste, from the key bar, the menu or ⌘V, goes through `paste` of the controller; "Reconnecting…" shows over the last screen; a machine without `terminals` in its `SYSTEM_INFO` shows "Update Taskflow on this machine to open terminals here." and sends no terminal message; `failed` shows the error and "Try again".
- [ ] **Step 2:** Implement.
  - `useConnection()` gains `terminalsSupported: boolean` from the handshake, next to `media`.
  - The phone sends no focus reports (DEC 1004), like t3code. An app that wants them keeps the last state the desktop gave it.
  - `shown` = screen focused, not `obscured`, `AppState` not `background`. `inactive` counts as shown. The change to `background` calls `setShown(false)` in the event handler itself, not in an effect, so the detach goes out within the background grace period.
  - The size the view reports while the keyboard animates is ignored; one size is sent when it settles. Use `KeyboardAvoider`.
  - Colours come from the machine's theme and follow it live. The view's area is the space under the header and above the key bar, so no row is hidden.
  - Pasting reads `isBracketedPaste` from the native view, whose queue has parsed all output written before.
  - The iPad pane uses the same component. A hardware keyboard hides the key bar's own keyboard button.
- [ ] **Step 3: Simulator check** on iPhone and iPad against a sandbox backend with a desktop window open: type `ls`, run `vim`, scroll, switch tabs, rotate, open Control Center (no resize on the desktop), go Home (desktop widens at once), come back.
- [ ] **Step 4:** Commit `feat(mobile): open terminals`.

### Task 4.4: The session menu

**Files:** Modify `packages/mobile/src/session/SessionMenuButton.tsx`, `close-session.ts` (`closeSessionAlertCopy`), `packages/mobile/src/workspace/WorkspacePane.tsx` (it shows the menu for SDK sessions only); test `SessionMenuButton.test.tsx`, `close-session.test.ts`

- [ ] **Step 1: Failing tests:**
  - A CLI session's menu has Chats (where no panel has them), Smaller text, Larger text, Rename and Close. The size entries are disabled at 8 and 20. The iPad pane shows the menu for it too.
  - Rename opens a prompt with the current name, and sends the trimmed name; an empty one sends nothing.
  - Close copy. Agent: "This stops Claude. You can restore the chat from Chats for 30 days." Shell: "This stops the shell and anything running in it." An agent terminal nothing was sent in (`ref.messaged === false`) isn't kept, so it says only "This stops Claude." Interrupted agent: as SDK chats today. The agent's name is `AGENT_DISPLAY_NAMES[type]`.
- [ ] **Step 2:** Implement, commit `feat(mobile): terminal session menu`.
