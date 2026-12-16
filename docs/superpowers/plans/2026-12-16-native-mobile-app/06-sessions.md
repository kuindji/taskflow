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
  - `composer-state.ts` and `.test.ts`: Send / Interrupt / Force stop
  - `subscription-plan.ts` and `.test.ts`: what the session screen should hold (live subscription, transcript, nothing)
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

// lib/feed-rows.ts
export type FeedRow =
    | { kind: "user"; id: string; text: string }
    | { kind: "assistant"; id: string; text: string; streaming: boolean }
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
export type ComposerMode = "send" | "interrupt" | "interrupting" | "force-stop" | "stopping";
export interface ComposerStopState { interruptedTurnKey: string | null; interruptedAt: number | null; forceSentTurnKey: string | null }
export function composerMode(turnKey: string | null, stop: ComposerStopState, now: number): ComposerMode;
// Stop state only counts for the turn it was made for: a new turnKey reads as "interrupt" again.

// lib/subscription-plan.ts
export type SessionHold = { kind: "live" } | { kind: "transcript" } | { kind: "none" };
export function sessionHold(view: SessionView): SessionHold; // chat/starting -> live, transcript -> transcript, cli/gone -> none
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
- **Composer** (keyed by `sessionTurnKey`, as the desktop's `SdkComposer` is):
  - No turn → `send`.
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
  - `session-view.test.ts`: one case per branch in **Rules**, plus an SDK ref with a live store state and items → `chat`.
  - `feed-rows.test.ts`:
    - The Section 1 segment fixture (`assistant_message`, `command_execution`, `file_change`, `assistant_message`) maps to `[assistant, work(count 2), assistant]`.
    - A trailing running group has `autoExpanded: true`; the same group followed by an assistant message has `false`.
    - A plan approval with a matching `proposed_plan` item lands on the `plan` row, not as an `approval` row.
    - A plan approval whose item isn't loaded becomes an `approval` row.
    - A `user_input` request becomes a `question` row after the timeline.
    - Ids are stable across two calls on equal input.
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
  - `packages/session-ui/src/requests/user-input-answers.test.ts`:
    - With `required` and `allowFreeText` both omitted and no options, free text shows, and an empty answer gives `missingQuestionId`.
    - `required: false` with no answer leaves the question out.
    - `allowEmpty: true` gives `""`, or `[]` for `multiSelect`.
    - `multiSelect` merges the picks with the typed text, without duplicating it.
    - Typed text wins over a pick for a single choice.
- [ ] **Step 2:** Run `bun test packages/mobile/src/lib packages/session-ui/src/requests`. Expected: FAIL.
- [ ] **Step 3: Implement** the six app modules, then move the two `session-ui` helpers (see **Files**) and switch the desktop to them.
  - `highlight.ts` imports `prismjs` core and the language components it lists, and maps Prism token types to roles. Prism components register on the global `Prism`, so import `prismjs` first.
  - Map `AnsiColorName` onto `MobileTheme.ansi`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(mobile): session view, feed rows, highlighting and composer logic`.

### Task 2: Chat feed and cards

- [ ] **Step 1: Build the views** to the preview's chat screen.
  - **`SessionScreen`:**
    - One effect keyed on `(backendId, sessionId, sessionHold(view).kind)`. For `live` it calls `subscribe(backendId, sessionId, transport, { agentType })`, with `unsubscribe` in its cleanup. For `transcript` it calls `loadTranscript`.
    - The view comes from live data (the `SessionRef.state` and status), so Resume from the phone or from the desktop moves `transcript` → `starting` → `chat`. The effect's cleanup runs before the live subscription, which takes over from the transcript (`sdk-session-store.ts` ~line 1044).
    - `backendId` comes from `useConnection()`.
    - The header shows the agent, then the session label, then the workspace title.
  - **`ChatFeed`:** `@legendapp/list` over `buildFeedRows`.
    - Keep the end in view while new rows arrive, with the same props t3code uses (`maintainScrollAtEnd`, `maintainVisibleContentPosition`; see `apps/mobile/src/features/threads/ThreadFeed.tsx` ~line 5279 at the pinned commit).
    - Show a "Jump to latest" chip when scrolled up.
    - Reaching the top with `hasMoreHistory` calls `loadOlderHistory`.
  - **`UserTurn`:** text in a `secondary` block, right-aligned at most 85% width.
  - **`AssistantText`:** plain prose on the background, rendered by the Section 3 markdown choice. `CodeBlock` handles fenced code: `FONT_CODE` at 13 pt, a horizontal scroll, `highlightCode` spans and a Copy button (`expo-clipboard`). Inline code uses `FONT_CODE` on `muted`.
  - **`WorkGroup`:** a collapsed row with the preview and `+<count - 1> more`. It opens to `WorkItemRow`s and remembers a manual toggle per group key.
    - A command row shows `$ <command>` and its exit code, then `CommandOutput`.
    - Output uses `parseAnsi` and is limited to 200 lines, with "Show all" calling `loadItemDetail` when the item says its output was truncated.
    - A file row shows the operation and path in `FONT_CODE`; no diff.
  - **`ApprovalCard`:** `warningTint` background and the title.
    - Show `command` or `filePath` in `FONT_CODE`, and `detail`, clipped with "Show more".
    - Buttons for the request's `options`: "Allow once", "Allow for session", "Always allow", "Deny". This is the desktop's wording; read `SdkPendingApprovalCard.tsx` for the order.
    - `supportsFeedback` adds a feedback field sent with Deny.
    - Every button calls `respondRequest`. While its promise is pending, the request id is in a local `submitting` set and the card's buttons are disabled. `finally` removes the id. A rejection shows the error under the buttons, and the card is usable again while the request is still pending, as desktop `SdkSessionView` (~line 202) does. After a reconnect the store's resync decides whether the card is still there.
  - **`QuestionCard`:**
    - The header and question, the options as choice rows (check marks for `multiSelect`), and a free-text field when `allowFreeText`.
    - `isSecret` uses `secureTextEntry`.
    - Free text shows when `showsFreeText(question)`. Submit uses `resolveUserInputAnswers`. On `missingQuestionId`, scroll to that question and mark it. Submission follows the same `submitting` rule as approvals.
  - **`PlanCard`:** the plan item's markdown in a bordered block. With an approval: "Approve plan" (`allow_once`) and "Keep planning" (`deny`, with optional feedback), as in `SdkProposedPlanCard.tsx`. It follows the same `submitting` rule.
  - **Banners**, inline above the composer:
    - the store's `connectionState === "error"` with its `error`
    - "Reconnecting…" while the client reconnects
- [ ] **Step 2: Build `Composer`.**
  - A `TextInput` (multiline, 16 pt, grows to 6 lines), with the mode button on the right driven by `composerMode(sessionTurnKey(meta), stop, now)`. It re-renders once a second only while the mode is `interrupting`.
  - Send calls `sendPrompt` and clears the draft with `clearDraftIfRevision`.
  - Respect the keyboard with `KeyboardAvoidingView` (iPhone) and the bottom safe area.
  - The permission-mode chip sits above the field only when the agent has one.
- [ ] **Step 3: Build the other views.**
  - **`TranscriptView`:** the feed read-only, with the bar "This session was interrupted." and "Resume" (`SESSION_RESUME`) and "Close" (`SESSION_CLOSE`, after a confirmation naming the session). After Resume the view moves to `starting`, then `chat`, on its own.
  - **`StartingView`:** the dot, "Starting <agent>…", and nothing else.
  - **`CliSessionCard`:**
    - The heading "Running in a terminal on <machine label>".
    - The text "<type> runs in a terminal tab on <machine>, so this app can only show its status. Open <workspace title> on the Mac to type into it."
    - The live `sessionRowLabel`.
  - **`SessionGone`:** "This session has ended." On the iPhone it pops back after 1.5 s; on two panes the tab is pruned.
- [ ] **Step 4: Build `NewSessionSheet`.**
  - Agents: `getInstalledSdkAgents(agents)`, as a list of lowercase type names.
  - Create calls `launchSdkSession(transport, { owner: { taskId } | { projectId }, agentType, launchId })`, with `launchId` from `newLaunchId()` made once when the sheet opens and reused for every retry.
  - On success, open the new session: push on the iPhone, select its tab on two panes.
  - On failure, show the error and a "Try again" that keeps the same `launchId`.
- [ ] **Step 5: Verify on a simulator** against a sandbox that runs real agents: `TASKFLOW_CONFIG_DIR=<scratch>` with the real `HOME`, so the agent CLIs stay logged in (see the old handoff's facts), seeded with `dev-seed.ts`.
  - Start a Claude SDK session from the phone in a seeded task and ask it to run `ls` and then write a short markdown answer with a code block. Check:
    - the work group opens while running and closes after the answer
    - the code is highlighted
    - command output shows
  - Ask it for something that needs approval (a file write in the default permission mode), then approve from the phone.
  - Ask it to use a question tool (Claude's `AskUserQuestion`), then answer from the phone.
  - Send a long task, press Interrupt, then check that Force stop appears at 10 s.
  - Open the same session in the dev desktop UI: `VITE_BACKEND_PORT=<port> VITE_BACKEND_TOKEN=<token> bun run dev` in `packages/ui`, with both values read from the sandbox's port handshake file (`config.portFile`, written by `writePortHandshake` in `backend/src/index.ts`). Don't print the token. A prompt sent from either side shows on both.
  - Interrupt the backend (restart it), then open the session: the transcript, then Resume works. Restart again, keep the transcript open on the phone, and Resume from the desktop: the phone's open screen moves to the live chat by itself.
  - Make an approval's reply fail (stop the backend right after tapping Allow): the card shows the error and is usable again after the reconnect.
  - Open the shell session: `CliSessionCard`.
  - On the iPad simulator: the same session in the right pane with the tab bar.
  - Save screenshots in `reviews/s6/`, then shut the simulator down and stop the sandbox and its agents.
- [ ] **Step 6:** `bun run typecheck` and `bun run lint` pass.
- [ ] **Step 7: Commit:** `feat(mobile): session chat, cards, composer and session states`.

## Done when

- Both tasks are committed and the simulator checks pass.
- The handoff records anything the chat doesn't render yet (for example a work-item kind shown only as its preview), so Section 7's review can judge it.
