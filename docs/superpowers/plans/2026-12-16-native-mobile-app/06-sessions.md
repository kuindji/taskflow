# Section 6: Sessions

**Goal:** Opening an SDK session shows its live chat, the same session the desktop shows:

- markdown with highlighted code
- a collapsible work log with command output
- approval, question and plan cards that answer back
- a composer with Send, Interrupt and Force stop

The owner can start a new session in any workspace. Interrupted sessions show their transcript with Resume and Close. CLI sessions say where they run.

**Spec:** "Sessions", "Look and layout → Chat". **Visual reference:** `previews/claude/` (chat, cards, composer, sheets).

## Files

- **Modify `packages/session-ui/`** so mobile reuses the desktop's rules instead of copying them:
  - `src/core.ts`: also export `matchPlanApprovalsToItems` and `PlanItemRef` from `components/plan-approval-link.ts` (it imports only `@taskflow/shared` types).
  - Create `src/requests/user-input-answers.ts` and `.test.ts`. Move `buildSubmittedAnswer` and `QuestionDraft` out of `SdkPendingUserInputCard.tsx` (~line 22), and turn the answer loop (~line 102) and the free-text rule (~line 145) into exported functions. The desktop card imports them back. Export them from `core.ts`.
  - Create `src/timeline/turn-key.ts`: `sessionTurnKey(meta)`, the desktop rule from `SdkSessionView.tsx` (~line 277) and `SdkComposer.tsx` (~line 76). Both desktop files use it. Export it from `core.ts`.
  - Then run the `core.ts` grep from Section 1 Task 1 Step 5 again, and the desktop's `SdkPendingUserInputCard.test.tsx` and `SdkComposer.test.tsx` from the repo root, one file at a time.
- **Create in `packages/mobile/src/lib/`** (pure, `bun test`):
  - `session-view.ts` and `.test.ts`: which view a session gets
  - `feed-rows.ts` and `.test.ts`: store state → feed rows
  - `highlight.ts` and `.test.ts`: `prismjs` tokens → spans
  - `ansi.ts` and `.test.ts`: SGR colour codes → spans
  - `command-output.ts` and `.test.ts`: which output actions a command row offers
  - `composer-state.ts` and `.test.ts`: Send / Interrupt / Force stop
  - `subscription-plan.ts` and `.test.ts`: what the session screen should hold (live subscription, transcript, nothing)
  - `hold-registry.ts` and `.test.ts`: reference counts per session key, so two mounted views of one session share one subscription
  - `request-submit.ts` and `.test.ts`: the submitting state of approval, question and plan cards
  - `launch-retry.ts` and `.test.ts`: when a new-session launch reuses its `launchId`
  - `session-nav.ts` and `.test.ts`: `sessionOpenAction(stack: readonly { name: string; sessionId?: string }[], target: string): "none" | "reset"`, and `requestToFocus(requestId: string | null, pending: readonly SdkPendingRequest[]): string | null`
- **Create in `packages/mobile/src/session/`:**
  - `SessionScreen.tsx`: routes on `resolveSessionView`, used by the stack route and by `WorkspacePane`
  - `ChatFeed.tsx`, `UserTurn.tsx`, `AssistantText.tsx`, `CodeBlock.tsx`, `WorkGroup.tsx`, `WorkItemRow.tsx`, `CommandOutput.tsx`
  - `ApprovalCard.tsx`, `QuestionCard.tsx`, `PlanCard.tsx`
  - `Composer.tsx`, `NewSessionSheet.tsx`
  - `TranscriptView.tsx`, `CliSessionCard.tsx`, `StartingView.tsx`, `SessionGone.tsx`
- **Modify:** `ExpandedWorkspace.tsx` and `TabBar.tsx` (Section 5): `New session` and `+` open `NewSessionSheet`. Delete the Section 5 placeholder route body.
- **Add with `bun add`:** `prismjs`, and `@types/prismjs` as a dev dependency. Add `expo-clipboard` with `bunx expo install`. The markdown packages are whatever Section 3's spike chose (see the handoff).

## Interfaces

- **Consumes:**
  - `useSdkSessionStore`, `makeSdkSessionKey`, `buildTimelineSegments`, `isWorkLogKind`, `isItemActive`, `describeWorkItemPreview`, `splitMarkdownBlocks`, `FORCE_STOP_AFTER_MS` (Section 1)
  - `launchSdkSession`, `newLaunchId`, `getInstalledSdkAgents`, `buildComposerConfigOptions`, `mobileBackendId` (Section 1)
  - `PillModel`, `sessionRowLabel`, `WorkspaceModel` (Section 5)
  - `useTheme`, `MobileTheme.ansi`, `FONT_CODE` (Section 3)
  - `useConnection` (Section 4)
- **Produces:**

```ts
// lib/session-view.ts
export type SessionView = "gone" | "cli" | "starting" | "chat" | "transcript";
export function resolveSessionView(ref: SessionRef | undefined, status: PillStatus, sdk: SdkSessionState | undefined): SessionView;
export function sessionErrorText(sdk: SdkSessionState | undefined): string | null; // state.error ?? snapshotMeta.error (a failed turn, e.g. Codex turn.completed.error, has no error item)
export function shouldReloadTranscript(view: SessionView, sdk: SdkSessionState | undefined): boolean; // transcript view whose load failed

// lib/command-output.ts
export function outputActions(item: { status: string; outputTruncated?: boolean }, localLineCount: number, shownLines: number):
    { expandLocal: boolean; fetchFull: boolean; note: string | null };
// More local lines than shown -> expandLocal. outputTruncated and finished -> fetchFull ("Load full output").
// outputTruncated and still running -> note "Full output once the command finishes"; no fetch (the store ignores detail loads for active items).

// lib/feed-rows.ts
export type FeedRow =
    | { kind: "user"; id: string; text: string }
    | { kind: "assistant"; id: string; text: string; streaming: boolean; truncated: boolean } // truncated = item.textTruncated
    | { kind: "work"; id: string; itemIds: string[]; preview: string; count: number; autoExpanded: boolean }
    | { kind: "plan"; id: string; itemId: string; approval: SdkPendingApprovalRequest | null }
    | { kind: "error"; id: string; message: string }
    | { kind: "approval"; id: string; request: SdkPendingApprovalRequest }
    | { kind: "question"; id: string; request: SdkPendingUserInputRequest };
export function buildFeedRows(state: SdkSessionState, sessionWorking: boolean): FeedRow[];

// lib/highlight.ts
export type CodeTokenRole = "plain" | "keyword" | "string" | "number" | "comment" | "function" | "type" | "punctuation" | "operator" | "variable";
export interface CodeSpan { text: string; role: CodeTokenRole }
export function highlightCode(code: string, language: string | undefined): CodeSpan[][]; // one array per line; unknown language -> all "plain"
export function codeRoleColor(role: CodeTokenRole, theme: MobileTheme): string;

// lib/ansi.ts
type AnsiColorName = keyof AnsiColors;  // from @taskflow/shared, not exported from ansi.ts
export interface AnsiSpan { text: string; fg: AnsiColorName | null; bold: boolean }
export function parseAnsi(input: string): AnsiSpan[][];  // per line; SGR 0/1/22/30-37/39/90-97 kept, every other escape dropped

// session-ui core: requests/user-input-answers.ts (moved from the desktop card)
export interface QuestionDraft { selected: string[]; freeText: string }
export function buildSubmittedAnswer(question: SdkUserInputQuestion, draft: QuestionDraft | undefined): string | string[] | null;
export function resolveUserInputAnswers(request: SdkPendingUserInputRequest, drafts: Record<string, QuestionDraft>):
    { answers: Record<string, string | string[]>; missingQuestionId: string | null }; // required defaults to true; allowEmpty gives "" or []
export function showsFreeText(question: SdkUserInputQuestion): boolean;            // allowFreeText !== false || no options
// session-ui core: timeline/turn-key.ts
export function sessionTurnKey(meta: SdkSessionMeta | undefined): string | null;    // running ? (activeTurnId ?? "running") : null

// lib/composer-state.ts
export type ComposerMode = "none" | "interrupt" | "interrupting" | "force-stop" | "stopping"; // the stop control only; Send is separate
export interface ComposerStopState { interruptedTurnKey: string | null; interruptedAt: number | null; forceSentTurnKey: string | null }
export function composerMode(turnKey: string | null, stop: ComposerStopState, now: number): ComposerMode;
// Stop state only counts for the turn it was made for: a new turnKey reads as "interrupt" again.

// lib/subscription-plan.ts
export type SessionHold = { kind: "live" } | { kind: "transcript" } | { kind: "none" };
export function sessionHold(view: SessionView): SessionHold; // chat/starting -> live, transcript -> transcript, cli/gone -> none

// lib/hold-registry.ts
export interface HoldRegistry {
    acquire(key: string, kind: "live" | "transcript", start: () => void, stop: () => void): () => void; // returns release
}
export function createHoldRegistry(): HoldRegistry;
// First acquire of a key runs start(); the last release runs stop(). Acquiring a key with a different kind stops the old hold first.

// lib/request-submit.ts
export interface SubmitState { submitting: string[]; errors: Record<string, string> } // by request id
export function beginSubmit(s: SubmitState, requestId: string): SubmitState;
export function endSubmit(s: SubmitState, requestId: string, error: string | null): SubmitState;
export function isActionable(s: SubmitState, requestId: string, pending: readonly SdkPendingRequest[]): boolean; // still pending and not submitting
export function pruneSubmit(s: SubmitState, pending: readonly SdkPendingRequest[]): SubmitState;              // drops ids no longer pending

// lib/launch-retry.ts (the PWA NewSessionSheet rule, ~line 233)
export interface LaunchRequest { owner: { taskId: string } | { projectId: string }; agentType: SdkAgentType }
export function launchIdFor(request: LaunchRequest, lastFailed: { request: string; launchId: string } | null, newId: () => string): string;
// Same request as the last failed attempt -> its launchId; anything else -> newId(). `request` is JSON.stringify(request).
```

## Rules

- **`resolveSessionView`:**
  - no ref → `gone`: the session closed while the screen was open
  - CLI mode → `cli`
  - SDK with `state === "interrupted"` → `transcript`
  - SDK with `state === "resuming"`, or with status `initializing` and no items yet → `starting`
  - anything else → `chat`
- **`buildFeedRows`:**
  - It walks `buildTimelineSegments(itemOrder, kinds)`.
  - `user_message` → `user`; `assistant_message` → `assistant`; `error` → `error`.
  - `proposed_plan` → `plan`, with its approval from `matchPlanApprovalsToItems`.
  - A work segment → `work`:
    - `preview` is `describeWorkItemPreview` of its last item, and `count` is the number of items.
    - `autoExpanded` follows desktop `SdkTimeline` (~line 325): a group is open while it runs, and closes once an assistant message follows it. That is, `(anyItemActive || (isTrailing && sessionWorking && !hasFollowingAssistant)) && !hasFollowingAssistant`.
  - Pending requests that aren't plan approvals with a plan item are appended in `createdAt` order, as `approval` or `question` rows.
  - Row ids are stable across renders: the item id, the group key or the request id.
- **Composer.** Send is its own button, available during a turn too (the desktop's `SdkComposer` keeps it beside Interrupt, and the preview's field reads "Queue a message" while the agent works). It's enabled when the trimmed text isn't empty and no send is in flight. The draft is cleared only after `sendPrompt` resolves; a rejection keeps the text and shows the error under the field.
- **Stop control** (keyed by `sessionTurnKey`, as the desktop's `SdkComposer` is):
  - No turn → `none` (no stop button).
  - A turn that wasn't interrupted → `interrupt`.
  - Interrupted, and less than `FORCE_STOP_AFTER_MS` since → `interrupting`. From then on → `force-stop`, which calls `interrupt(…, true)`.
  - After force stop → `stopping` until the turn ends.
  - If the desktop starts a new turn meanwhile, the new key starts at `interrupt`.
  - A rejected interrupt or force RPC clears that part of the stop state, so the button comes back.
  - The draft lives in `setDraft` / `clearDraftIfRevision` under the session key, so it follows the desktop's draft rules.
  - Agent config: show only the permission-mode control from `buildComposerConfigOptions` (for example Claude's plan mode), sent with `setConfig`. Models and effort are never shown.

## Tasks

### Task 1: Pure session logic

- [ ] **Step 1: Write the tests.**
  - `session-view.test.ts`: one case per branch in **Rules**, plus an SDK ref with a live store state and items → `chat`. `sessionErrorText` returns `snapshotMeta.error` for a failed turn with no error item. `shouldReloadTranscript` is true for a transcript view in `connectionState: "error"`.
  - `command-output.test.ts`: a finished 201-line result → `expandLocal` only; a running, wire-truncated command → the note and no fetch; the same command finished → `fetchFull`.
  - `feed-rows.test.ts`:
    - The Section 1 segment fixture (`assistant_message`, `command_execution`, `file_change`, `assistant_message`) maps to `[assistant, work(count 2), assistant]`.
    - A trailing running group has `autoExpanded: true`; the same group followed by an assistant message has `false`.
    - A plan approval with a matching `proposed_plan` item lands on the `plan` row, not as an `approval` row.
    - A plan approval whose item isn't loaded becomes an `approval` row.
    - A `user_input` request becomes a `question` row after the timeline.
    - Ids are stable across two calls on equal input.
    - An assistant item with `textTruncated: true` gives `truncated: true`.
  - `highlight.test.ts`:
    - `highlightCode("const a = 1;", "ts")` has a `keyword` span `"const"` and a `number` span `"1"`.
    - A two-line input gives two lines.
    - `"cobol"` gives all `plain`.
    - Aliases: `ts`/`typescript`, `js`, `sh`/`bash`/`shell`, `json`, `swift`, `py`.
  - `ansi.test.ts`:
    - `"\u001b[31mred\u001b[0m ok"` → `[{text:"red",fg:"red"},{text:" ok",fg:null}]`.
    - `\u001b[1;92m` is bold `brightGreen`.
    - Cursor and OSC sequences are dropped.
    - `\r\n` splits lines.
  - `composer-state.test.ts`:
    - the five modes, and the exact boundary at `FORCE_STOP_AFTER_MS`
    - turn A interrupted at t, turn B (a new key from the desktop) at t + 3 s → `interrupt`, and at t + 11 s still `interrupt`
  - `subscription-plan.test.ts`: every `SessionView` maps as in the signature.
  - `session-nav.test.ts`: `[Sidebar]` → `reset`; `[Sidebar, Session A]`, open A → `none`; `[Sidebar, Session A, Pair]`, open B → `reset` (so Back from B returns to the sidebar); `[Sidebar, Archived]`, open B → `reset`. `requestToFocus("r2", [r1])` → `null`; `requestToFocus("r2", [r1, r2])` → `"r2"`.
  - `hold-registry.test.ts`: two acquires of one key start once; releasing one doesn't stop; releasing both stops once; a `transcript` → `live` acquire stops the transcript hold before starting live.
  - `request-submit.test.ts`: a rejected submit for a still-pending request leaves it actionable with the error; a request that left `pendingRequests` (resolved, reply lost) is pruned.
  - `launch-retry.test.ts`: same owner and agent after a failure → the same id; a different agent → a new id (the backend fingerprints owner, agent and options, `handlers/session.ts` ~line 133, and rejects a reused id with a different fingerprint).
  - `packages/session-ui/src/requests/user-input-answers.test.ts`:
    - With `required` and `allowFreeText` both omitted and no options, free text shows, and an empty answer gives `missingQuestionId`.
    - `required: false` with no answer leaves the question out.
    - `allowEmpty: true` gives `""`, or `[]` for `multiSelect`.
    - `multiSelect` merges the picks with the typed text, without duplicating it.
    - Typed text wins over a pick for a single choice.
- [ ] **Step 2:** Run `bun test packages/mobile/src/lib packages/session-ui/src/requests`. Expected: FAIL.
- [ ] **Step 3: Implement** the app modules, then move the two `session-ui` helpers (see **Files**) and switch the desktop to them.
  - `highlight.ts` imports `prismjs` core and the language components it lists, and maps Prism token types to roles. Prism components register on the global `Prism`, so import `prismjs` first.
  - Map `AnsiColorName` onto `MobileTheme.ansi`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): session view, feed rows, highlighting and composer logic`.

### Task 2: Chat feed and cards

- [ ] **Step 1: Build the views** to the preview's chat screen.
  - **`SessionScreen`:**
    - One effect keyed on `(backendId, transport, sessionId, sessionHold(view).kind)` acquires a hold from the app's single `HoldRegistry`: `live` starts `subscribe(backendId, sessionId, transport, { agentType })` and stops with `unsubscribe`; `transcript` starts `loadTranscript`. Its cleanup releases the hold. So a session shown in two places (the iPad pane and a pushed route, say) is subscribed once.
    - **One way to open a session** (sidebar rows, tabs, alerts): `openSession(sessionId, requestId?)` applies `sessionOpenAction(stack, sessionId)` from `lib/session-nav.ts`, where `stack` is the list of route names and session ids. `"none"` when the top route is that session (the tap only focuses the request card); otherwise `"reset"`, dispatched as `CommonActions.reset` to `[Sidebar, Session(sessionId)]`. So from any screen (Pair, Machines, Archived, another chat) the stack ends as the sidebar plus one chat, and Back always returns to the sidebar. A pairing in flight carries on in the controller when Pair unmounts. No `getId`, no route rearranging. Pin `@react-navigation/*` to the major `bunx expo install` picks for SDK 58 and record it in the handoff.
    - The view comes from live data (the `SessionRef.state` and status), so Resume from the phone or from the desktop moves `transcript` → `starting` → `chat`. The effect's cleanup runs before the live subscription, which takes over from the transcript (`sdk-session-store.ts` ~line 1044).
    - `backendId` comes from `useConnection()`.
    - The header shows the agent, then the session label, then the workspace title.
  - **`ChatFeed`:** `@legendapp/list` over `buildFeedRows`.
    - Keep the end in view while new rows arrive, with the same props t3code uses (`maintainScrollAtEnd`, `maintainVisibleContentPosition`; see `apps/mobile/src/features/threads/ThreadFeed.tsx` ~line 5279 at the pinned commit).
    - Show a "Jump to latest" chip when scrolled up.
    - Reaching the top with `hasMoreHistory` calls `loadOlderHistory`.
  - **`UserTurn`:** text in a `secondary` block, right-aligned at most 85% width.
  - **`AssistantText`:** plain prose on the background, rendered by the Section 3 markdown choice. When `truncated` and not streaming, "Load full message" calls `loadItemDetail(…, "text")`, as desktop `SdkTimeline` (~line 449) does; the full text replaces the preview. The backend budgets snapshot text, so opening a long desktop conversation hits this. `CodeBlock` handles fenced code: `FONT_CODE` at 13 pt, a horizontal scroll, `highlightCode` spans and a Copy button (`expo-clipboard`). Inline code uses `FONT_CODE` on `muted`.
  - **`WorkGroup`:** a collapsed row with the preview and `+<count - 1> more`. It opens to `WorkItemRow`s and remembers a manual toggle per group key.
    - A command row shows `$ <command>` and its exit code, then `CommandOutput`.
    - Output uses `parseAnsi` and shows the first 200 lines. `outputActions` decides: "Show all" expands the local text; "Load full output" calls `loadItemDetail(…, "output")`; the note shows while a truncated command still runs.
    - A file row shows the operation and path in `FONT_CODE`; no diff.
  - **`ApprovalCard`:** `warningTint` background and the title.
    - Show `command` or `filePath` in `FONT_CODE`, and `detail`, clipped with "Show more".
    - Buttons for the request's `options`: "Allow once", "Allow for session", "Always allow", "Deny". This is the desktop's wording; read `SdkPendingApprovalCard.tsx` for the order.
    - `supportsFeedback` adds a feedback field sent with Deny.
    - Every button calls `respondRequest`, tracked with `request-submit.ts`: `beginSubmit`, then `endSubmit` in `finally` with the error, if any. Buttons are enabled when `isActionable`. A rejection shows the error under the buttons, as desktop `SdkSessionView` (~line 202) does. `pruneSubmit` runs when `pendingRequests` changes, so a request resolved by the backend (reply lost) disappears after resync.
  - **`QuestionCard`:**
    - The header and question, the options as choice rows (check marks for `multiSelect`), and a free-text field when `allowFreeText`.
    - `isSecret` uses `secureTextEntry`.
    - Free text shows when `showsFreeText(question)`. Submit uses `resolveUserInputAnswers`. On `missingQuestionId`, scroll to that question and mark it. Submission follows the same `submitting` rule as approvals.
  - **`PlanCard`:** the plan item's markdown in a bordered block. With an approval: "Approve plan" (`allow_once`) and "Keep planning" (`deny`, with optional feedback), as in `SdkProposedPlanCard.tsx`. It follows the same `submitting` rule.
    - When `markdownTruncated` is set: while streaming, "Plan truncated while streaming — full plan available once finished"; after, "Load full plan" calls `loadItemDetail(…, "markdown")`, as the desktop card does (~line 172). "Approve plan" stays disabled until the full plan is loaded.
  - **Banners**, inline above the composer:
    - `sessionErrorText(state)`: the store's error, or the failed turn's `snapshotMeta.error`, as desktop `SdkSessionView` (~line 334) shows it
    - "Reconnecting…" while the client reconnects
- [ ] **Step 2: Build `Composer`.**
  - A `TextInput` (multiline, 16 pt, grows to 6 lines; placeholder "Queue a message" during a turn), a Send button, and, beside it, the stop button driven by `composerMode(sessionTurnKey(meta), stop, now)`. It re-renders once a second only while the mode is `interrupting`.
  - Send calls `sendPrompt`; on success it clears the draft with `clearDraftIfRevision`, on failure it keeps it and shows the error. Send disables while its RPC is pending.
  - Verify on the simulator (Step 5): sending a follow-up during a running turn works while Interrupt stays visible.
  - Respect the keyboard with `KeyboardAvoidingView` (iPhone) and the bottom safe area.
  - The permission-mode chip sits above the field only when the agent has one.
- [ ] **Step 3: Build the other views.**
  - **`TranscriptView`:** while `shouldReloadTranscript`, a "Couldn't load this transcript." strip with "Try again", and the screen reloads it by itself on the next `transport.onReconnect` (the gated one). Then the feed read-only, with the bar "This session was interrupted." and "Resume" (`SESSION_RESUME`) and "Close" (`SESSION_CLOSE`, after a confirmation naming the session). After Resume the view moves to `starting`, then `chat`, on its own, once the live session ref arrives.
    - Resume shows only when the ref has a `nativeSessionId`, the desktop's `resumeAvailable` rule (`ui/src/stores/session-sync.ts` ~line 54). Otherwise the bar says "<label> stopped when the backend restarted and cannot be resumed." and offers only Close.
    - While the Resume RPC runs, the button shows "Resuming…" and is disabled. A rejection shows its message inline and re-enables it.
  - **`StartingView`:** the dot, "Starting <agent>…", and nothing else.
  - **`CliSessionCard`:**
    - The heading "Running in a terminal on <machine label>".
    - The text "<type> runs in a terminal tab on <machine>, so this app can only show its status. Open <workspace title> on the Mac to type into it."
    - The live `sessionRowLabel`.
  - **`SessionGone`:** "This session has ended." On the iPhone it pops back after 1.5 s; on two panes the tab is pruned.
- [ ] **Step 4: Build `NewSessionSheet`.**
  - Agents: `getInstalledSdkAgents(agents)`, as a list of lowercase type names.
  - Create calls `launchSdkSession(transport, { owner: { taskId } | { projectId }, agentType, launchId })`, with `launchId = launchIdFor(request, lastFailed, newLaunchId)`. After a failure, `lastFailed` remembers the request and its id.
  - On success, open the new session: push on the iPhone, select its tab on two panes.
  - On failure, show the error and "Try again". The agent list stays editable; changing the agent gets a new id by the rule above.
- [ ] **Step 5: Verify on a simulator** against a sandbox that runs real agents: `TASKFLOW_CONFIG_DIR=<scratch>` with the real `HOME`, so the agent CLIs stay logged in (see the old handoff's facts), seeded with `dev-seed.ts`.
  - Start a Claude SDK session from the phone in a seeded task and ask it to run `ls` and then write a short markdown answer with a code block. Check:
    - the work group opens while running and closes after the answer
    - the code is highlighted
    - command output shows
  - Ask it for something that needs approval (a file write in the default permission mode), then approve from the phone.
  - Ask it to use a question tool (Claude's `AskUserQuestion`), then answer from the phone.
  - Send a long task, press Interrupt, then check that Force stop appears at 10 s.
  - Open the same session in the dev desktop UI: `VITE_BACKEND_PORT=<port> VITE_BACKEND_TOKEN=<token> bun run dev` in `packages/ui`, with both values read from the sandbox's port handshake file (`config.portFile`, written by `writePortHandshake` in `backend/src/index.ts`). Don't print the token. Start the sandbox backend with `TASKFLOW_UI_ORIGINS=http://localhost:5199` and run Vite on that port (`bun run dev -- --port 5199 --strictPort`); the backend checks the renderer's origin before its token (`ws/auth.ts` ~line 275). Before the continuity check, confirm the renderer shows the sandbox's projects. A prompt sent from either side shows on both.
  - Interrupt the backend (restart it), then open the session: the transcript, then Resume works. Restart again, keep the transcript open on the phone, and Resume from the desktop: the phone's open screen moves to the live chat by itself.
  - (Submit failures are covered by `request-submit.test.ts`; don't reproduce them by killing the backend, which destroys the pending request.)
  - Open the shell session: `CliSessionCard`.
  - On the iPad simulator: the same session in the right pane with the tab bar.
  - Save screenshots in `reviews/s6/`, then shut the simulator down and stop the sandbox and its agents.
- [ ] **Step 6:** `bun run typecheck` and `bun run lint` pass.
- [ ] **Step 7: Commit:** `feat(mobile): session chat, cards, composer and session states`.

## Done when

- Both tasks are committed and the simulator checks pass.
- The handoff records anything the chat doesn't render yet (for example a work-item kind shown only as its preview), so Section 7's review can judge it.
