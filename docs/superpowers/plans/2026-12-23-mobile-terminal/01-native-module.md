# Section 1: the native terminal view (gate)

Goal: settle the spec's first two risks before anything is built on them. Nothing user-visible ships from this section.

Source, at commit `9b5a8d8c`: `apps/mobile/modules/t3-terminal`. Get it with the sparse clone in `chain.md`; a full clone takes minutes.

### Task 1.1: Port the module

**Files:**
- Create: `packages/mobile/modules/taskflow-terminal/expo-module.config.json`, `ios/TaskflowTerminal.podspec`, `ios/TaskflowTerminalModule.swift`, `ios/TaskflowTerminalView.swift`, `ios/VTTerminalViewport.swift`, `ios/TerminalOutputBuffer.swift`, `ios/TerminalTextSelectionViewController.swift`
- Create: `packages/mobile/scripts/fetch-ghostty.ts`
- Create: `packages/mobile/src/native/terminal-view.tsx`
- Modify: `packages/mobile/scripts/ios-build.ts` (`prepareNative`), `packages/mobile/package.json` (`ios:sim`), `packages/mobile/.gitignore`, `THIRD_PARTY_LICENSES.md`, `packages/mobile/src/generated/licenses.json` (generated)
- Test: `packages/mobile/scripts/fetch-ghostty.test.ts`

**Interfaces — produces:**

```ts
// src/native/terminal-view.tsx
export interface TerminalViewHandle {
    /** `reset` replaces the screen and drops automatic replies this data causes. */
    writeOutput(data: string, reset: boolean): Promise<void>;
    resetInput(): Promise<void>;
    /** DEC mode 2004, read when a paste happens. */
    isBracketedPaste(): Promise<boolean>;
}
export interface TerminalViewProps {
    ref?: Ref<TerminalViewHandle>;
    terminalKey: string;
    fontSize: number;
    theme: TerminalViewTheme; // background, foreground, cursor, palette (16 hex strings)
    sharedGrid: TerminalGrid | null;
    readOnly: boolean;
    /** Changing it raises the keyboard. */
    focusRequest: number;
    onInput(data: string, reply: boolean): void;
    onPaste(text: string): void;
    onSize(grid: TerminalGrid): void;
    style?: StyleProp<ViewStyle>;
}
export function TerminalView(props: TerminalViewProps): ReactElement;
```

`TerminalGrid` is `{ cols: number; rows: number }`. Section 2 puts it in `@taskflow/shared`; declare it there now.

- [ ] **Step 1: `fetch-ghostty.ts`, test first.** Port `vendor-libghostty-vt-ios.sh` as `ensureGhostty(options: { fetchZip(): Promise<Uint8Array>; sha256: string; targetDir: string }): Promise<"present" | "installed">`. Tests: a wrong checksum throws `Ghostty download has the wrong checksum` and leaves no target; a right one unpacks and drops the macOS slice; a second call returns `"present"` without fetching (a marker file holds the checksum).
  - URL `https://release.files.ghostty.org/libghostty-vt/1.0.2/ghostty-vt-1.0.2.xcframework.zip`, SHA-256 `15477209ce86ad1c944f217e925c84acf796ecc51aba7a935aaa1a7769890bd6`.
  - Target `modules/taskflow-terminal/ios/Vendor/`, git-ignored.
- [ ] **Step 2:** Call it from `prepareNative` and before `ios:sim`'s prebuild.
- [ ] **Step 3: Port the Swift files.** Keep behaviour; drop Android-parity and `initialBuffer` code, `captureRequest`, `appearanceScheme` and `autoFocus`. Changes from the original:
  - `onInput` sends `{ data, reply }`; `reply` is true only for `terminalViewport.onReply`.
  - `writeOutput(reset: true)` sets a flag that silences `onReply` while that data is fed, also when the surface is created later from the kept buffer.
  - `isBracketedPaste` returns `modeEnabled(2004)`.
  - Podspec: platform iOS 18.0, `static_framework`, `vendored_frameworks`, x86_64 excluded for the simulator, as in the original.
- [ ] **Step 4: Licences.** Add Ghostty (MIT) and the ported t3code files, run `bun packages/mobile/scripts/gen-licenses.ts`.
- [ ] **Step 5:** `bun test packages/mobile/scripts/fetch-ghostty.test.ts` and `bun run --cwd packages/mobile typecheck` pass. Commit `feat(mobile): native terminal view from t3code`.

### Task 1.2: Prove it with our snapshots

**Files:**
- Create: `packages/mobile/src/dev/TerminalProbe.tsx`, `packages/mobile/src/dev/terminal-fixtures.json`, `packages/backend/scripts/record-terminal-fixture.ts`
- Modify: the place that shows `MarkdownProbe` under `EXPO_PUBLIC_PROBE`

- [ ] **Step 1: Fixtures.** The script runs a command in a real `PtyManager` at 54×40, then writes `getSnapshot` plus `supplementalSnapshotSequence` and the following live output. Record: Claude Code after one answer, Codex full screen, and a shell printing 256 colours, true colour, CJK, ZWJ emoji and box drawing. Use throwaway prompts in an empty temp folder; check the files for private paths before committing.
- [ ] **Step 2: Probe screen.** `EXPO_PUBLIC_PROBE=terminal` shows a picker of the fixtures in a `TerminalView`, prints every `onInput` and `onSize`, and has a button that streams 5 MB of output in 16 KB writes and shows dropped frames.
- [ ] **Step 3: Simulator, Debug.** Compare each fixture with the same snapshot in the desktop's xterm: same text, colours and cursor position. Check typing, a hardware-keyboard Ctrl+C, swipe scrolling in both screens, long press → Select Text, and that `reset` writes cause no `reply`.
- [ ] **Step 4: iPhone 15 Pro, Debug and Release.** Same checks with agent-device. In Release the stream keeps the UI responsive; note the dropped frames.
- [ ] **Step 5:** Write the results in `handoff.md`, commit `test(mobile): terminal view probe`, shut the simulator down and delete build products.

**Gate.** Stop and report to the owner if the module doesn't build in Debug or Release, a fixture draws wrong in a way Swift changes can't fix in this section, or streaming freezes the app. The fallback is xterm.js in a web view, and it is the owner's call. If everything passes, chain on.
