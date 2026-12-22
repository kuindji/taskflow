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

Stopped with `X`: `exitedReviewMode`, then an `agentMessage` "Review was interrupted. Please re-run /review and wait for it to complete.", then `turn/completed id=R status=interrupted`. `turn/steer` during a review fails with `X` as the expected id.

`thread/settings/update` sent just before `review/start` is confirmed by `thread/settings/updated` with the new sandbox, approval policy and reviewer before the review starts. The notification can come just before or after the `{}` reply, and **none comes when nothing changed**. `thread/start` reports the initial `sandbox`, `approvalPolicy` and `approvalsReviewer`. During compact, `tokenUsage.last.totalTokens` is the size after compacting.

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
  - `skills/changed` marks the list as not loaded (null) → the next `listCommands()` returns the new list; if that refresh fails, only `compact` and `review`, and a typed skill goes through `skills-needed`, never the old path
  - `skills/changed` arrives during a load and the old reply comes first: neither the menu nor a waiting `/skill` ever uses the old reply
  - `start()` resolves while `skills/list` is still pending, and an ordinary prompt reaches `turn/start` while it is
- [ ] **Step 2:** `bun test src/services/sdk/__tests__/codex-driver.test.ts -t commands` → FAIL.
- [ ] **Step 3:** Implement. Start loading right after the thread exists, without awaiting it. This meets the spec's "cannot hold up the session" with no start-time wait; `listCommands()` awaits the load in flight; sending awaits it only when routing says `skills-needed`. The new startup call shifts existing assertions on request order and index in `codex-driver.test.ts` (about 23 places): make the default fake answer `skills/list`, and have those tests look requests up by method. Do not weaken what they check. Add the four new methods to `codexSchemasFixture` from `codex app-server generate-ts`/`generate-json-schema --experimental` and validate against it as the other methods do. A `skills/changed` during a load discards that load's result and starts another; callers already waiting get the second one, within one 10-second limit overall.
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
  - sending `/unslop fix this` calls `turn/start` with the skill entry, then text `$unslop fix this`, then images, and the user item's text is `/unslop fix this` whether the echo comes before or after the reply, with one user item only; also with an echo that arrives after `dispatchTurn` returned while a steer is pending, where both messages keep their own text
  - sending `/unslop` while the list is null retries `skills/list` once; on failure it throws `SdkDefinitivePreDeliveryError("Couldn't load Codex skills")` and sends no `turn/start`, so a queued entry stays retryable
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Keep two texts per turn, evicted together with the other per-turn dedup state: the wire text (`$unslop fix this`), which the existing primary-versus-steer matcher compares, and the typed text, shown on the primary user item. A steer never uses either.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(sdk): run Codex skills from a slash command (TSK-34)`.

### Task 2.3: Compact

- [ ] **Step 1: Failing tests**, replaying the recorded order
  - `sendPrompt("/compact")` calls `thread/compact/start` and resolves only after `turn/started`, also when the reply and `turn/started` arrive in the same read
  - items: a user message `/compact`, then on completion an assistant message "Conversation compacted"; the turn completes and the next prompt goes out
  - no "Conversation compacted" after a failed or interrupted compact
  - an automatic `contextCompaction` inside a normal turn stays invisible, as today
  - context size: the count from `thread/tokenUsage/updated` during the compact is published; with no such count, `contextTokens: 0` is, and cumulative totals do not change
  - JSON-RPC refusal → `SdkDefinitivePreDeliveryError`; transport failure or the deadline → an ordinary `Error`, so the manager marks a queued entry uncertain
  - no reply, or a reply with no `turn/started`: one deadline of `initTimeoutMs` covers both, and `sendPrompt` rejects. The process and session are left alone
  - after the deadline the compact stays tracked: every further prompt, ordinary or command, is refused with `SdkDefinitivePreDeliveryError("Codex hasn't started the last /compact yet. Try again in a moment.")` and no RPC is sent
  - the late start then runs as the tracked compact (typed message, "Conversation compacted", completion), and prompts go out again; a late JSON-RPC refusal also ends the wait
- [ ] **Step 2:** Run with `-t compact` → FAIL.
- [ ] **Step 3:** Implement. Arm the start tracking before writing the request. Disarm it on exit, close and force stop. Never stop the process on the deadline: a driver exit makes `session-lifecycle.ts` remove the session and delete its history. Since nothing else is sent while a compact is unconfirmed, a late start is never ambiguous.
- [ ] **Step 4:** Run the whole file → PASS. **Step 5:** Commit `feat(sdk): compact Codex sessions (TSK-34)`.

### Task 2.4: Review

**Files:** also `sdk/types.ts`, `sdk-session-manager.ts`; tests also in `sdk-session-queue.test.ts`.

**Produces:** `SdkDriverHandle.steeringPaused?(): boolean`, true while a Codex compact or review is dispatching or active. `canSteerNow` returns false when it is true. The stored `session.activeSteering` never changes because of it; `buildQueueState` and the snapshot report `session.activeSteering && !steeringPaused`, and when that result changes at a turn's start or end the manager advances `queueRevision` and broadcasts the queue state. The new revision matters: a client that is subscribing replays only buffered events newer than its snapshot. Both clients already follow this field, so they need no change.

- [ ] **Step 1: Failing tests, access**
  - `thread/settings/update` goes out before `review/start`, with model, effort, approvalPolicy, approvalsReviewer and sandboxPolicy
  - after `setConfig({ sandbox: "read-only" })` it carries the read-only policy; a `setConfig` already waiting when `/review` is sent is included; one sent later applies after `review/start` went out
  - a resumed session with no saved approval policy whose thread reports `on-request`: the update carries `approvalPolicy: "on-request"` and `approvalsReviewer: "user"`
  - switching from full access to read-only, with the `{}` reply first and the notification later: `review/start` waits for the notification
  - nothing changed since the last report: `review/start` goes out after the reply, with no notification; also when the saved report is a bare `{ type: "workspaceWrite" }`
  - asked for `{ type: "readOnly" }` and Codex reports `networkAccess: true`, or a workspace policy with an extra writable root: refused
  - the reported approval policy, reviewer or sandbox does not match, or never arrives within `initTimeoutMs` → `SdkDefinitivePreDeliveryError`, no `review/start`
  - the thread reported no default effort, the update went through and `review/start` was refused: resetting effort to default is refused, as after a normal turn with an override
  - the settings update is refused or times out → `SdkDefinitivePreDeliveryError`, `review/start` is never called, and later `setConfig` calls still work
- [ ] **Step 2: Failing tests, turn**
  - `/review` → `{ target: { type: "uncommittedChanges" } }`; `/review focus on auth` → `{ type: "custom", instructions: "focus on auth" }`
  - Taskflow sees one turn, `R`: one `turn.started`, one `turn.completed`, and it accepts the next prompt; run it with items before the reply, with `turn/started` before the reply, and with completion before the reply is handled
  - `enteredReviewMode` alone (no reply, no `turn/started`) binds `R`: `turn.started` and the typed item go out before `sendPrompt` resolves
  - the review completes and its reply never comes: `sendPrompt` resolves, and the next prompt goes out
  - one user item, with the typed text and not Codex's prompt
  - the unfinished reviewer `agentMessage` and its deltas never show; the final text shows once
  - an approval request during a review still opens; force stop settles the turn as interrupted
- [ ] **Step 3: Failing tests, stop**
  - `interrupt()` sends `turn/interrupt` with `X`
  - pressed after `R` is known and before `X`, it waits for `X`, then sends
  - the review completes, the process exits or force stop runs while it waits: it returns without sending
  - `X` never comes: it fails after `interruptTimeoutMs`, like today's interrupt
- [ ] **Step 4: Failing tests, manager**
  - a queued `/review` that is refused stays queued, held, and not uncertain; one that fails in transport after `review/start` was written becomes uncertain; one whose turn evidence arrived is removed even if the reply then fails
  - during a review or compact, a plain follow-up with `mode: "steer"` is queued and `steerPrompt` is not called; promoting a queued message does not steer; on the next ordinary turn steering works
  - subscribers get `activeSteering` off (snapshot and `SDK_SESSION_QUEUE_CHANGED`) when a review or compact turn starts and on again when it completes, so "Send now" goes and comes back on both clients; also for a client whose subscribe was in flight when the review started (test in `sdk-session-store.test.ts`)
- [ ] **Step 5:** Run the files in parallel → FAIL.
- [ ] **Step 6: Implement.**
  - **Ids:** `activeTurnId` stays `R`, so existing consumers agree. `R` is bound by whichever comes first: the reply, the `enteredReviewMode` item, or `turn/started`'s `rootTurnId`. Keep the record that this review was accepted until `sendPrompt` has settled, also after the turn's caches are evicted. Hold the interrupt id apart: on `turn/started` whose `rootTurnId` differs from `id`, while a review is dispatching or active, record `id` first, then call `ensureTurnStarted(rootTurnId)`. Clear it on completion. Outside a review, nested turns behave as today.
  - **Stop:** a separate waiter for the interrupt id, tied to that review. `turnStartWaiters` cannot serve, because `ensureTurnStarted(R)` returns early once `R` has started. After waiting, check that `R` is still active before sending.
  - **Access:** resolve the effective policy as the chat shows it, `currentApprovalPolicy ?? threadDefaultApprovalPolicy`, and pick the reviewer from that. Keep the last effective settings Codex reported, from `thread/start`, `thread/resume` and every `thread/settings/updated` for this thread. After the update's reply, send `review/start` only once they match what was asked for: approval policy, reviewer and sandbox. Compare the whole sandbox policy: fill in the protocol's defaults for that sandbox type (`networkAccess: false`, empty `writableRoots`, both exclude flags false) on **both** sides, then require equality. Extra access Codex reports is a mismatch. Taking the settings, updating the thread, that check and writing `review/start` are one `setConfigQueue` operation, bounded by `initTimeoutMs`; it does not hold the queue for the reply. Set the "sent on prior turn" flags when the settings update succeeds, even if the review is then refused.
  - **Delivery:** a refusal before or by `review/start` is `SdkDefinitivePreDeliveryError`; a failure after it was written is an ordinary `Error`, unless an item or `turn/started` for the review already arrived, which counts as accepted. `review/start` has a reply deadline of `initTimeoutMs`.
  - **Text:** drop `agentMessage` items and deltas until `exitedReviewMode`.
- [ ] **Step 7:** Run `codex-driver`, `sdk-session-manager` and `sdk-session-queue` tests completely, in parallel → PASS.
- [ ] **Step 8:** Typecheck, lint, format, commit `feat(sdk): review from a Codex chat (TSK-34)`.
