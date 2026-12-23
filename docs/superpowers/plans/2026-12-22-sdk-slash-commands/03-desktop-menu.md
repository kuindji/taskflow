# Section 3: Menu rules, store and desktop

### Task 3.1: Menu rules

**Files:** Create `packages/session-ui/src/commands/slash-menu.ts`, test beside it. Export from `core.ts` only what mobile uses (Section 4).

**Produces:**

```ts
export type SlashMenuRow =
    | { type: "heading"; label: "Commands" | "Skills" }
    | { type: "command"; command: SdkCommand };
/** The first word without its slash, or null when the menu must stay closed. */
export function slashQuery(text: string, caret: number): string | null;
export function buildSlashMenu(commands: readonly SdkCommand[], query: string): SlashMenuRow[];
export function isExactCommand(commands: readonly SdkCommand[], query: string): boolean;
export function applySlashPick(text: string, name: string): { text: string; caret: number };
```

- [ ] **Step 1: Failing tests**

```ts
slashQuery("/", 1) === "";  slashQuery("/co", 3) === "co";  slashQuery("/co", 0) === null
slashQuery("/compact now", 12) === null;  slashQuery("/compact now", 4) === "compact"
slashQuery("/Users/me", 9) === null;  slashQuery(" /co", 4) === null;  slashQuery("hi /co", 6) === null
applySlashPick("/co", "compact") → { text: "/compact ", caret: 9 }
applySlashPick("/co keep this", "compact") → { text: "/compact keep this", caret: 9 }
isExactCommand(list, "COMPACT") === true;  alias "cost" of "usage" === true;  "comp" === false
```

  Ordering, on `[context, compact, usage(alias cost), codex:review(skill), code-review(skill), unslop(skill, "Cut AI tells")]`:
  - `""` → heading Commands, compact, context, usage, heading Skills, codex:review, code-review, unslop
  - `"review"` → codex:review (part after `:`), code-review (contains); no headings
  - `"cost"` → usage; `"TELLS"` → unslop (description); `"zzz"` → `[]`
  - a list with only skills has no "Commands" heading; ties keep the agent's order
- [ ] **Step 2:** `bun test packages/session-ui/src/commands/slash-menu.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Ranks: 0 name prefix, 1 prefix of a part after `:` or of an alias, 2 name contains, 3 description contains.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit `feat(session-ui): slash menu rules (TSK-34)`.

### Task 3.2: Store

**Files:** Modify `packages/session-ui/src/store/sdk-session-store.ts`; test beside it.

**Produces:**

```ts
export interface SdkCommandsState { status: "loading" | "ready" | "failed"; commands: SdkCommand[] }
commandsBySession: Record<string, SdkCommandsState>;
loadCommands: (key: string, transport: SdkTransport, sessionId: string) => Promise<void>;
```

- [ ] **Step 1: Failing tests**
  - first load: `loading` with `[]`, then `ready` with the list
  - a second load keeps showing the old list until the answer arrives, then replaces it
  - two calls at once send one request
  - rejection with nothing cached → `failed` with `[]`, and the promise does not reject; with a cached list → also `failed` with `[]`, so a stale command is never offered (spec: a failed request shows no menu)
  - `forgetSession` and `clearBackend` drop the entry, and an answer arriving afterwards does not bring it back
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; clean up inside `evictSessions`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(session-ui): load agent commands on demand (TSK-34)`.

### Task 3.3: Desktop menu

**Files:** Create `packages/session-ui/src/components/SdkSlashMenu.tsx`; modify `SdkComposer.tsx`, `SdkSessionView.tsx`. Tests: `SdkComposer.test.tsx`, `SdkSessionView.test.tsx`.

**Produces:** `SdkComposer` props `commands?: SdkCommandsState` and `onCommandsNeeded?: () => void`. `SdkSessionView` passes the store entry and calls `loadCommands`. `SdkSlashMenu` only draws: rows, active index, `listboxId`, `onPick`, `onHover`, `loading`.

- [ ] **Step 1: Failing tests**
  - typing `/` calls `onCommandsNeeded` once per opening and shows a `role="listbox"`; more letters filter without another call
  - `loading` with no list → "Loading commands…"; `failed`, no match, or `ready` with `[]` → no listbox
  - Down/Up move over commands, skip headings and stop at the ends; `aria-activedescendant` follows; the active row scrolls into view
  - Enter on `/co` puts `/compact ` in the draft, calls no `onSendPrompt`, and focus stays in the textarea; Tab and a click do the same
  - `/compact` in full + Enter sends once, also after moving the highlight with Down; the same for a full alias. Tab and a click still pick the highlighted row
  - Escape with the menu open and a turn running: menu closes, `onInterrupt` not called; the next Escape interrupts; the menu stays closed while the draft starts with `/`, and opens for a new `/`
  - Escape with the menu open while editing a queued message closes only the menu
  - `isComposing` keys, Shift+Enter and Cmd/Ctrl+Enter behave as without the menu
  - `/Users/me/x` pasted → no listbox; `disabled` → no listbox
- [ ] **Step 2:** `bun test packages/session-ui/src/components/SdkComposer.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Track the caret from `onChange` and `onSelect`. Handle menu keys at the top of `handleKeyDown`, after the composing check. Rows use `onMouseDown` + `preventDefault` so the textarea keeps focus. Place the menu above the capsule, same width, `max-h` of eight rows, using the options popover's card, border and shadow classes. Check that no ancestor clips it; if one does, use the Radix portal the options popover uses.
- [ ] **Step 4:** Run the two test files separately, in parallel → PASS.
- [ ] **Step 5:** Typecheck `session-ui` and `ui`, lint, format, commit `feat(session-ui): slash command menu in the desktop composer (TSK-34)`.
