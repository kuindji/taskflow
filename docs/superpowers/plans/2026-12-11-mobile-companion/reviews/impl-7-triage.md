# Section 7 Review Triage (`@taskflow/session-ui`)

## Round 1 (Fresh Neon Subagent)

| # | Severity | Verdict | Action |
|---|---|---|---|
| 1 | P1 | Confirmed | Remove custom `onClick` on `DropdownMenu.Trigger`, wrap `DropdownMenu.Content` in `DropdownMenu.Portal`, update test to trigger via `PointerEvent("pointerdown")` / keyboard |
| 2 | P1 | Confirmed (verified against `sdk-session-manager.ts:1399-1482`) | Mirror backend `status` transitions on `turn.completed`, `request.opened`, `request.resolved`; merge `session.usage`; prune empty string config keys; fix `SdkTimeline` `meta?.activeTurnId != null` |
| 3 | P1 | Confirmed | Subscribe reactively via `useShallow` to lightweight `proposed_plan` metadata (`id`, `turnId`, `status`) in `SdkSessionView` and `SdkTimeline` |
| 4 | P1 | Confirmed | Add `snapshotEpoch` to `SdkSessionState`, guard `loadOlderHistory` success and catch paths against stale generation/epoch/cursor |
| 5 | P2 | Confirmed | Key `SdkTimeline` and `SdkComposer` by `sessionKey`, reset `SdkSessionView` error/responding state and guard async handlers against `sessionKey` changes, reset card draft state on `requestId` change |
| 6 | P2 | Confirmed | Add custom `urlTransform` rejecting unsafe schemes and `//` while preserving `path:line[:col]` and Windows paths; only render `<a target="_blank">` for explicit `https?:`/`mailto:` |
| 7 | P2 | Confirmed | Catch prompt errors inside `SdkComposer.handleSend` while preserving draft text |
| 8 | P2 | Confirmed | Restrict `matchPlanApprovalsToItems` to `status === "proposed"` and plan-card-supported options (`allow_once`/`deny`); show truncation warning on `SdkProposedPlanCard` |
| 9 | P2 | Confirmed | Track active detail load token + check generation/snapshotEpoch between pagination chunks; always clear `itemDetailLoading` on completion and guard `catch` |
| 10 | P2 | Confirmed | Render truncation footer and `"Load full ..."` button even when budgeted preview is empty (`""` / `[]`) in `CommandOutputPanel`, `SdkToolCallCard`, and `FileSearchResults` |
| 11 | P3 | Confirmed | Drop live events while in `"error"` state, clear `pendingBuffer` at `runSync` start, match `clearBackend` strictly by `backendId` |
| 12 | P3 | Confirmed | Guard `SdkToolCallCard` `toggleHeaderProps.onKeyDown` with `event.target === event.currentTarget` |

## Round 2 (Codex `gpt-6.2-sol`)

| # | Severity | Verdict | Action |
|---|---|---|---|
| 1 | P1 | Confirmed | Remove cross-turn fallback in `matchPlanApprovalsToItems` so unmatched plan approvals stay in the request dock |
| 2 | P2 | Confirmed | Render `TimelineTailScroller` after the scroll container `div` in `SdkTimeline` so `scrollerRef.current` is attached on initial mount |
| 3 | P2 | Confirmed | Recover latest failed turn's error in `buildSnapshotMeta` and render `snapshotMeta.error` alert banner in `SdkSessionView` |
| 4 | P2 | Confirmed | Defer `loadItemDetail` until items settle (`status !== "running"` / `!streaming`) in store and UI components so coalesced live deltas are never duplicated |
| 5 | P2 | Confirmed | Preserve Windows drive-qualified paths (`C:\...`, `C:/...`) in `FileSearchResults` `parseFullOutputMatches` |
| 6 | P2 | Confirmed | Add explicit unset default `<option value="" disabled>` in `SdkComposer` model/effort/permission selectors so displayed state is truthful and first explicit option is selectable |
| 7 | P2 | Confirmed | Import `katex/dist/katex.min.css` directly in `SdkMarkdown.tsx` |

## Round 3 (Codex `gpt-6.2-sol`)

| # | Severity | Verdict | Action |
|---|---|---|---|
| 1 | P1 | Confirmed | Add additive `planItemId?: string` to `SdkPendingApprovalRequest`, emit it in Claude and ACP drivers when linked to a `proposed_plan`, and require exact `planItemId` match in `matchPlanApprovalsToItems` so unlinked/ambiguous plan approvals stay in the dock |
| 2 | P2 | Confirmed | Store unsent composer drafts per session key in `useSdkSessionStore` (`draftsBySession` / `setDraft`) and wire controlled `value`/`onValueChange` in `SdkComposer` so drafts survive resync error screens and retries |
| 3 | P2 | Confirmed | Stop appending live deltas onto already-truncated snapshot/upsert fields in `appendDeltaToItem`, and render an explicit truncation notice while streaming/running until the full field can be loaded |
| 4 | P2 | Confirmed | Track `inFlightSubscribe` on `SessionRuntime` and order `SDK_SESSION_UNSUBSCRIBE` after the in-flight subscribe settles (skipping if the same transport re-subscribed to the session) |
| 5 | P2 | Confirmed | Reposition overlapping IDs into their historical page position during `loadOlderHistory` while retaining newer live item data |
| 6 | P2 | Confirmed | Extract `parseStructuredSearchOutputText` to `@taskflow/shared` (`sdk-search-output.ts`), reuse it in `acp-protocol.ts` and `FileSearchResults.tsx`, and fall back to raw `<pre>` output when `unparsedOutput` is present |

## Round 4 (Codex `gpt-6.2-sol`)

| # | Severity | Verdict | Action |
|---|---|---|---|
| 1 | P1 | Confirmed | Render approval scope fields (`command`, `filePath`, non-duplicate `detail`) on `SdkProposedPlanCard` right above the plan approval buttons so users always see full backend scope |
| 2 | P2 | Confirmed | Add optional `required?: boolean` to `SdkUserInputQuestion`, emit `required: required.has(id)` in `acp-elicitation.ts`, allow skipping optional questions and omit unanswered optionals from submitted `answers` |
| 3 | P2 | Confirmed | Track `draftRevisionsBySession` + `clearDraftIfRevision` in `useSdkSessionStore` so a delayed prompt completion after remount never wipes a newer draft |
| 4 | P2 | Confirmed | Add `supportsFeedback?: boolean` to `SdkPendingApprovalRequest`, set `true` in `claude-driver.ts`, and gate deny-reason / plan-feedback text inputs on `supportsFeedback === true` |
| 5 | P2 | Confirmed | Add `outputTruncated?: boolean` to `SdkFileSearchItem`, set it in `sdk-session-manager.ts` when match paths/previews or list length are clipped, and expose `"Load full output"` in `FileSearchResults` when `outputTruncated` is true |

## Round 5 (Codex `gpt-6.2-sol`) — 0 P0/P1, 3 P2 (all resolved)

| # | Severity | Verdict | Action |
|---|---|---|---|
| 1 | P2 | Confirmed | Add optional `allowEmpty?: boolean` to `SdkUserInputQuestion`, emit it from `acp-elicitation.ts` (`field.allowsEmpty` / `minItems === 0`), and submit explicit `""` / `[]` for required empty-allowed fields |
| 2 | P2 | Confirmed | Accumulate live `item.delta` (`field: "output"`) for `file_search` items in `fileSearchStreamOutputByItemId` and render live streamed matches / `"Searching…"` in `FileSearchResults` |
| 3 | P2 | Confirmed | Remove `line-clamp-3` in `FileSearchResults` when full output has been loaded so long match lines remain readable |
