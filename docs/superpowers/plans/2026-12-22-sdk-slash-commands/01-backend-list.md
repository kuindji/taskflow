# Section 1: Command list on the backend

### Task 1.1: Shared type and helpers

**Files:**
- Modify: `packages/shared/src/types/sdk.ts`, `packages/shared/src/constants.ts` (and `index.ts` if types are listed there)
- Create: `packages/backend/src/services/sdk/sdk-commands.ts`
- Test: `packages/backend/src/services/sdk/__tests__/sdk-commands.test.ts`

**Produces:**

```ts
// shared
export interface SdkCommand {
    /** Without the leading slash. */
    name: string;
    description: string;
    argumentHint?: string;
    aliases?: string[];
    kind: "command" | "skill";
}
export interface SdkSessionCommandsPayload { sessionId: string }
export interface SdkSessionCommandsResponse { commands: SdkCommand[] }
// MSG.SDK_SESSION_COMMANDS: "sdk-session:commands"

// sdk-commands.ts
export const COMMAND_DESCRIPTION_MAX = 200;
export function toSdkCommand(raw: {
    name: string; description?: string; argumentHint?: string;
    aliases?: readonly string[]; kind: SdkCommand["kind"];
}): SdkCommand;
/** `/name rest` split; null for non-commands, nested paths and path-led prose. */
export function parseSlashCommand(text: string): { name: string; args: string } | null;
/** `/tmp is full`: a known root directory followed by more text. */
export function isRootPathProse(firstToken: string, hasFollowingText: boolean): boolean;
```

- [ ] **Step 1: Failing tests**

```ts
expect(toSdkCommand({ name: "x", description: "a\n  b", kind: "skill" }).description).toBe("a b");
expect(toSdkCommand({ name: "x", description: "y".repeat(300), kind: "skill" }).description).toHaveLength(200); // ends with "…"
expect(toSdkCommand({ name: "x", argumentHint: "", aliases: [], kind: "command" }))
    .toEqual({ name: "x", description: "", kind: "command" });
expect(parseSlashCommand("/review the diff\nplease")).toEqual({ name: "review", args: "the diff\nplease" });
expect(parseSlashCommand("  /compact ")).toEqual({ name: "compact", args: "" });
expect(parseSlashCommand("/Users/me/x")).toBeNull();
expect(parseSlashCommand("/tmp is full")).toBeNull();
expect(parseSlashCommand("/tmp")).toEqual({ name: "tmp", args: "" });
expect(parseSlashCommand("/")).toBeNull();
expect(parseSlashCommand("hello /compact")).toBeNull();
```

- [ ] **Step 2:** `cd packages/backend && bun test src/services/sdk/__tests__/sdk-commands.test.ts` → FAIL, module missing.
- [ ] **Step 3: Implement.** Move `OPENCODE_ROOT_PATH_SEGMENTS` from `acp-driver.ts` into `sdk-commands.ts` (unexported) and make OpenCode's `validatePrompt` call `isRootPathProse`. Its other conditions stay as they are.
- [ ] **Step 4:** Same command → PASS; `bun test src/services/sdk/__tests__/acp-driver.test.ts -t OpenCode` → PASS.
- [ ] **Step 5:** Commit `feat(sdk): shared shape and parsing for agent commands (TSK-34)`.

### Task 1.2: The request

**Files:**
- Modify: `sdk/types.ts` (`SdkDriverHandle`), `sdk/sdk-session-manager.ts` (next to `getItemDetail`), `handlers/session.ts`, `ws/mobile-policy.ts` (`MOBILE_SCOPED_SESSION_WS_TYPES`), `packages/backend/tests/fake-sdk.ts`
- Test: `sdk/__tests__/sdk-session-manager.test.ts`, and the existing mobile policy test

**Produces:** `SdkDriverHandle.listCommands?(): Promise<SdkCommand[]>` and `SdkSessionManager.listCommands(sessionId: string, callerCtx?: ClientContext): Promise<SdkSessionCommandsResponse>`.

- [ ] **Step 1: Failing tests** (`FakeSdkHandle` gains `commands?: SdkCommand[]`, returned by `listCommands`)
  - a live session returns the handle's commands
  - a handle without `listCommands` returns `{ commands: [] }`
  - a session that is not live rejects with `SDK session not found`
  - the driver's answer is held back and the session closes, or is replaced by a new generation, before it arrives: rejects with `SDK session not found`
  - a mobile caller of a master session rejects with `Session is not accessible from mobile`, checked before and after the driver call, as `readLiveOrTranscript` does
  - a mobile client may send `MSG.SDK_SESSION_COMMANDS`
- [ ] **Step 2:** Run both test files → FAIL.
- [ ] **Step 3:** Implement with `publishedLiveSession` and `assertMobileReadEligible`. After the last await, check that the same session object is still the published one and not `closed`. It is a read: no `assertAndBindMobileMutationSync`, no event, no persistence.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sdk): request a live session's agent commands (TSK-34)`.

### Task 1.3: Claude

**Files:** Modify `claude-driver.ts` (init result near line 3805, `handleSdkMessage` near 3478, handle near 3908). Test: `claude-driver.test.ts`.

- [ ] **Step 1: Failing tests**, with `initializationResult` returning `commands`:

```ts
{ name: "compact", description: "Free up context", argumentHint: "<instructions>", builtin: true }
{ name: "dataviz", description: "long text", menuDescription: "Chart guidance", argumentHint: "", builtin: true }
{ name: "unslop", description: "Cut AI tells (user)", argumentHint: "", source: "user" }
{ name: "__remote-workflow", description: "internal", argumentHint: "", builtin: true }
{ name: "agents", description: "(removed) Ask Claude", argumentHint: "", builtin: true }
```

  Expect `compact` (command, hint kept), `dataviz` (command, "Chart guidance"), `unslop` (skill), and nothing else. Then a `{ type: "system", subtype: "commands_changed", commands: [...] }` message replaces the whole list and emits no stream event. Malformed entries (no name) are skipped.
- [ ] **Step 2:** `bun test src/services/sdk/__tests__/claude-driver.test.ts -t commands` → FAIL.
- [ ] **Step 3:** Implement. `menuDescription` is not in the SDK's type: read it through `isRecord`/`asString`. `commands_changed` can arrive before `started`, even before `initializationResult()` resolves; store it, and let the initial list fill in only if no update came first (an empty update counts). Test that order.
- [ ] **Step 4:** Run the whole file → PASS.
- [ ] **Step 5:** Commit `feat(sdk): list Claude commands and skills (TSK-34)`.

### Task 1.4: ACP agents

**Files:** Modify `acp-protocol.ts` (lines 1662, 2009), `acp-driver.ts` (lines 1868, 2652, 5407). Tests: `acp-protocol.test.ts`, `acp-driver.test.ts`.

The parsed update becomes `{ kind: "available_commands_update"; commands: Array<{ name: string; description?: string; argumentHint?: string }> }`, the hint coming from ACP's `input.hint`. The driver's `availableCommands` becomes a `Map` by name, so its existing `has()` checks do not change.

- [ ] **Step 1: Failing tests**
  - protocol: description and `input: { hint: "[path]" }` are kept; `input: null` gives no hint; nameless entries are dropped
  - Antigravity: `goal`, `unslop` → both `kind: "command"`
  - Kimi: `compact` → command, `skill:unslop` → skill
  - OpenCode advertising `init`, `review`, `compact` → only `compact`
  - a second update replaces the first
  - before any update → `[]`
- [ ] **Step 2:** Run both files with `-t commands` → FAIL.
- [ ] **Step 3:** Implement. OpenCode filters with the same `OPENCODE_SAFE_COMMANDS` that `validatePrompt` reads.
- [ ] **Step 4:** Run both files completely, in parallel → PASS.
- [ ] **Step 5:** `bun run typecheck` in `shared` and `backend`, lint and format your files, commit `feat(sdk): list ACP agent commands (TSK-34)`.
