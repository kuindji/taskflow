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
- Consumes: `createTerminalAttachment` (2.1), the messages of 2.1 and 3.3, `SdkTransport`.
- Produces:

```ts
export type TerminalStatus = "loading" | "live" | "reconnecting" | "ended" | "unsupported" | "failed";
export interface TerminalController {
    /** On screen, not covered, app not in the background. False detaches. */
    setShown(shown: boolean): void;
    /** What fits on this device, from the native view. */
    setSize(size: TerminalGrid): void;
    input(data: string, reply: boolean): void;
    retry(): void;
    dispose(): void;
}
export function createTerminalController(deps: {
    sessionId: string;
    owner: { taskId: string } | { projectId: string };
    transport: SdkTransport;
    write(data: string, reset: boolean): Promise<void>;
    onGrid(grid: TerminalGrid | null): void;
    onStatus(status: TerminalStatus): void;
}): TerminalController;
```

- [ ] **Step 1: Failing tests** with a fake transport:
  - Nothing is requested until it is shown and has a size. Then: attach with the size, a snapshot with `scrollback: 2000`, and the first write has `reset: true`.
  - `the grid reaches the view before the screen does`.
  - `hiding detaches at once`, before any other request. Showing again attaches and loads a new snapshot.
  - `a lost connection`: status `reconnecting`, input is dropped, not queued; after `onReconnect` it attaches again, and typing works once the snapshot is in.
  - A gap in the sequence or a `TERMINAL_RESYNC` reloads the snapshot. With no snapshot it uses `SESSION_HISTORY` with `fit`.
  - Input keeps its order; `reply` is passed on; replies while loading are dropped.
  - `SESSION_EXITED` writes the exit line, sets `ended` and stops input. A later detach error is ignored.
  - An attach refused as not permitted or unknown gives `unsupported`; any other failure `failed`, and `retry` starts over.
- [ ] **Step 2:** Implement, commit `feat(mobile): terminal controller`.

### Task 4.3: The screen

**Files:**
- Create: `packages/mobile/src/terminal/TerminalScreen.tsx`, `packages/mobile/src/terminal/TerminalKeyBar.tsx`, `packages/mobile/src/terminal/use-terminal-shown.ts`
- Modify: `packages/mobile/src/session/SessionScreen.tsx`, `packages/mobile/src/native/preferences.ts`, `packages/mobile/src/theme/theme.ts` if a colour is missing
- Delete: `packages/mobile/src/session/CliSessionCard.tsx`, `cliCardText` and `cliActivityLabel` with their tests, if nothing else uses them
- Test: `packages/mobile/src/terminal/TerminalScreen.test.tsx`

**Interfaces — produces:** `loadTerminalFontSize(): Promise<number>`, `saveTerminalFontSize(size: number): Promise<void>`; sizes 8–20, step 1, default 12.

- [ ] **Step 1: Failing tests** with `TerminalView` mocked: opening doesn't raise the keyboard; a tap on the keyboard button does; ctrl stays lit until the next key, then clears; paste asks `isBracketedPaste` and sends one input; "Reconnecting…" shows over the last screen; `unsupported` shows "Update Taskflow on this machine to open terminals here."; `failed` shows the error and "Try again".
- [ ] **Step 2:** Implement.
  - `shown` = screen focused, not `obscured`, `AppState` not `background`. `inactive` counts as shown.
  - The size the view reports while the keyboard animates is ignored; one size is sent when it settles. Use `KeyboardAvoider`.
  - Colours come from the machine's theme and follow it live. The view's area is the space under the header and above the key bar, so no row is hidden.
  - The iPad pane uses the same component. A hardware keyboard hides the key bar's own keyboard button.
- [ ] **Step 3: Simulator check** on iPhone and iPad against a sandbox backend with a desktop window open: type `ls`, run `vim`, scroll, switch tabs, rotate, open Control Center (no resize on the desktop), go Home (desktop widens at once), come back.
- [ ] **Step 4:** Commit `feat(mobile): open terminals`.

### Task 4.4: The session menu

**Files:** Modify `packages/mobile/src/session/SessionMenuButton.tsx`, `close-session.ts` (`closeSessionAlertCopy`); test `SessionMenuButton.test.tsx`, `close-session.test.ts`

- [ ] **Step 1: Failing tests:**
  - A CLI session's menu has Chats (where no panel has them), Smaller text, Larger text, Rename and Close. The size entries are disabled at 8 and 20.
  - Rename opens a prompt with the current name, and sends the trimmed name; an empty one sends nothing.
  - Close copy. Agent: "This stops Claude. You can restore the chat from Chats for 30 days." Shell: "This stops the shell and anything running in it." Interrupted agent: as SDK chats today. The agent's name is `AGENT_DISPLAY_NAMES[type]`.
- [ ] **Step 2:** Implement, commit `feat(mobile): terminal session menu`.
