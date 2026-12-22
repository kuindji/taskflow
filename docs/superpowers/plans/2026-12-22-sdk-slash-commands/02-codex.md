# Section 2: Codex commands

All in `packages/backend/src/services/sdk/codex-driver.ts` unless said otherwise; tests in `__tests__/codex-driver.test.ts` with `createFakeRpcFactory`. The file is 3571 lines: put parsing and list-building in a new `codex-commands.ts`, and leave turn bookkeeping in the driver.

## What Codex 0.179.0 really sends (recorded 2026-12-22)

**Compact**, also on a thread with no turns yet:

```
thread/compact/start → {}
turn/started        id=T rootTurnId=T
item/started        contextCompaction  turnId=T
thread/tokenUsage/updated  turnId=T
item/completed      contextCompaction  turnId=T
turn/completed      id=T
```

No `userMessage` arrives, and the turn id is unknown until `turn/started`.

**Review:** two ids. `R` comes back from `review/start` and is on every item and the completion. `X` is only on `turn/started`, and is the only id `turn/interrupt` accepts.

```
item/started, item/completed  enteredReviewMode  turnId=R     (can precede turn/started)
review/start → { turn: { id: R } }                            (order against items varies)
turn/started      id=X rootTurnId=R
item/*            userMessage  turnId=R   text = Codex's own review prompt
item/*            commandExecution … turnId=R
item/started      agentMessage turnId=R   (raw reviewer output, never completed)
item/*            exitedReviewMode  turnId=R  review=<final text>
item/*            agentMessage turnId=R   text = same final text
turn/completed    id=R
```

`turn/interrupt` with `R` fails: `-32600 expected active turn id R but found X`. With today's driver, `X` would become the active turn and never complete.

**Skill:** `turn/start` with `[{ type: "skill", name, path }, { type: "text", text: "$name rest" }]` works. The echoed `userMessage` carries `$name rest`, not what the user typed.

### Task 2.1: The list

**Files:** Create `codex-commands.ts`; modify `codex-driver.ts`. Test: `codex-driver.test.ts`.

**Produces:**

```ts
export interface CodexSkill { name: string; path: string; description: string }
export function parseCodexSkills(result: unknown): CodexSkill[];   // enabled only, deduped by name
export function buildCodexCommands(skills: readonly CodexSkill[]): SdkCommand[];
```

The driver keeps `skills: CodexSkill[] | null` (null = never loaded) and `loadSkills(): Promise<void>`, single-flight, `skills/list` with `{ cwds: [ctx.cwd] }` and a 10-second timeout.

- [ ] **Step 1: Failing tests**
  - `listCommands()` → `compact` ("Summarize the conversation to free up context"), `review` ("Review uncommitted changes", hint `[instructions]`), then enabled skills with `interface.shortDescription ?? shortDescription ?? description`
  - a disabled skill is absent; a skill named `review` does not produce a second `review`
  - `skills/list` rejects → only `compact` and `review`; the next `listCommands()` asks again
  - `skills/changed` → the next `listCommands()` returns the new list; a failed refresh keeps the old one
  - `start()` resolves while `skills/list` is still pending
- [ ] **Step 2:** `bun test src/services/sdk/__tests__/codex-driver.test.ts -t commands` → FAIL.
- [ ] **Step 3:** Implement. Start loading right after the thread exists, without awaiting it. This meets the spec's "cannot hold up the session" with no start-time wait; `listCommands()` and sending await the load in flight. A `skills/changed` during a load triggers one more load after it.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sdk): list Codex commands and skills (TSK-34)`.

### Task 2.2: Routing, refusals and skills

**Produces:** `CodexPendingPrompt` gains nothing; `dispatchTurn` first resolves a route:

```ts
export type CodexRoute =
    | { kind: "turn" }
    | { kind: "compact" }
    | { kind: "review"; instructions: string | null }
    | { kind: "skill"; skill: CodexSkill; args: string }
    | { kind: "refused"; message: string };
/** `skills: null` = list not loaded; an unknown name is then `skills-needed`. */
export function routeCodexPrompt(
    text: string, hasImages: boolean, skills: readonly CodexSkill[] | null,
): CodexRoute | { kind: "skills-needed" };
```

- [ ] **Step 1: Failing tests** for the pure function

```ts
route("hello") → turn;  route("/Users/me/x") → turn;  route("/tmp is full") → turn
route("/compact") → compact
route("/compact keep the plan") → refused "Codex takes no instructions with /compact"
route("/compact", images) → refused "/compact can't take images"
route("/review") → review, instructions null;  route("/review focus on auth") → review, "focus on auth"
route("/review", images) → refused "/review can't take images"
route("/unslop fix this") → skill, args "fix this"
route("/nope") → refused "Codex has no /nope command in SDK chat."
route("/nope", skills null) → skills-needed;  route("/compact", skills null) → compact
```

  and for the driver
  - `validatePrompt` throws `SdkDefinitivePreDeliveryError` with the refusal, and passes on `skills-needed`
  - sending `/unslop fix this` calls `turn/start` with the skill entry, then text `$unslop fix this`, then images, and the user item's text is `/unslop fix this` whether the echo comes before or after the reply, with one user item only
  - sending `/unslop` while the list is null retries `skills/list` once; on failure it throws "Couldn't load Codex skills" and sends no `turn/start`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Show typed text through a display-text override set at dispatch, next to `dispatchAttachmentsByPath`, and use it for the turn's primary user message only, never for a steer.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sdk): run Codex skills from a slash command (TSK-34)`.

### Task 2.3: Compact and review turns

- [ ] **Step 1: Failing tests**, replaying the recorded orders above

  Compact:
  - `sendPrompt("/compact")` calls `thread/compact/start` and resolves only after `turn/started`; if none comes within `initTimeoutMs`, it rejects with an ordinary `Error` (delivery uncertain), and the driver is not left dispatching
  - items: a user message `/compact`, then on completion an assistant message "Conversation compacted"; the turn completes
  - a compact that fails or is interrupted shows no "Conversation compacted"
  - an automatic `contextCompaction` inside a normal turn stays invisible, as today

  Review:
  - `thread/settings/update` is sent before `review/start`, with exactly the model, effort, approvalPolicy, approvalsReviewer and sandboxPolicy that `turn/start` would send now
  - after `setConfig({ sandbox: "read-only" })`, that update carries the read-only policy
  - settings update rejects → `SdkDefinitivePreDeliveryError`, and `review/start` is never called
  - `/review` → `{ target: { type: "uncommittedChanges" } }`; `/review focus on auth` → `{ type: "custom", instructions: "focus on auth" }`
  - Taskflow sees one turn, `R`: one `turn.started`, one `turn.completed`, and it accepts the next prompt; run it with items before the reply, and with `turn/started` before the reply
  - one user item, with the typed text and not Codex's prompt
  - the unfinished reviewer `agentMessage` and its deltas never show; the final text shows once
  - `interrupt()` sends `turn/interrupt` with `X`; pressed before `turn/started`, it waits for `X`
  - an approval request during a review still opens, and force stop still settles the turn as interrupted
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement.** Keep `activeTurnId = R` so every existing consumer agrees, and hold the interrupt id separately: on `turn/started` with `rootTurnId` present and different from `id`, call `ensureTurnStarted(rootTurnId)` and record `id` as the id to interrupt; clear it on completion. Apply this alias only while a review is dispatching or active, so nested turns elsewhere keep today's behaviour. During a review, drop `agentMessage` items and deltas until `exitedReviewMode`. Share the settings fields with `turn/start` through one helper instead of copying them. Serialize the settings update with `setConfigQueue`, so a change made at the same moment cannot fall between it and the review. Update the "sent on prior turn" flags as `turn/start` does.
- [ ] **Step 4:** Run the whole file → PASS. Run `sdk-session-manager.test.ts` and `sdk-session-queue.test.ts` in parallel → PASS.
- [ ] **Step 5:** Typecheck, lint, format, commit `feat(sdk): compact and review Codex sessions (TSK-34)`.
