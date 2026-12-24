# 1. Notes and replies

Spec part 1. Two tasks, one commit at the end.

## Task 1: Claude's mark

**Files:** modify `packages/backend/src/services/sdk/claude-driver.ts`, `packages/shared/src/types/sdk.ts` (comment on `phase`: no longer Codex only); test `packages/backend/src/services/sdk/__tests__/claude-driver.test.ts`.

**Produces:** Claude `assistant_message` items carry `phase?: "commentary" | "final_answer"`.

How it works today: `content_block_stop` calls `closeTextBlock`, which emits the finished item and pushes an entry to `streamedTextByMessageId`. `message_delta` comes later and holds `delta.stop_reason`. `handleAssistantMessage` may re-emit an item when its text differs.

- [ ] **Step 1: Write failing tests**, using the file's fake query and stream-event helpers. Each checks the last `item.upsert` per item id.

| Test | Stream | Expect |
|---|---|---|
| `marks text before a tool call as commentary` | text, `tool_use` Bash, `stop_reason: "tool_use"` | `phase: "commentary"`, text unchanged, `streaming: false` |
| `marks the end of a turn as the final answer` | text, `end_turn`; again with `stop_sequence` | `final_answer` |
| `marks every text block of a message` | text, thinking, text, `end_turn` | both text items marked, the reasoning item has no `phase` key |
| `text before a question or a plan is an answer` | text, `AskUserQuestion`, `tool_use`; again with `ExitPlanMode` | `final_answer` |
| `leaves an interrupted or cut-off message unmarked` | text without `message_delta`; again with `max_tokens` | no `phase` key |
| `keeps the mark when the complete message corrects the text` | mark, then a complete assistant message with other text | new text and the mark |
| `keeps the mark when a turn is re-attributed` | unstamped background turn (copy the setup of "matches Claude results to prompt UUIDs…") | final item has the background turn id and the mark |
| `marks a complete message that was never streamed` | assistant message with `stop_reason: "end_turn"`, no stream events | `final_answer` |
| `marks a block that closes after the stop reason` | text without `content_block_stop`, `message_delta`, `message_stop`; again closed only by `result` | one item id, final text, `streaming: false`, the mark, all before `turn.completed` |
| `a complete message before the block stops keeps text and mark` | extend the order of "reconciles an assistant message that arrives before content_block_stop…" with `message_delta` | corrected text and the mark, one item id |
| `a complete-only message with a question is an answer` | text and `AskUserQuestion` in one never-streamed message, `stop_reason: "tool_use"` | `final_answer` |
| `a late mark never changes an item's turn` | text closes while attribution is ambiguous, then `message_delta` carries the active prompt's uuid, then a complete message corrects the text | every upsert of that item has the same turn id |
| `a complete message can bring the mark itself` | it says `end_turn` and no `message_delta` comes: once before the block closes, once after with identical text | `final_answer`, one item id |
| `does not mark subagent text` | streamed, and complete-only, with `parent_tool_use_id` set | no `phase` key |

- [ ] **Step 2: Run** `bun test packages/backend/src/services/sdk/__tests__/claude-driver.test.ts`. The new marking tests fail.

- [ ] **Step 3: Implement.**
  - Export nothing new; add near the other helpers: `function phaseForStopReason(stopReason: unknown, asksOwner: boolean): SdkAssistantMessageItem["phase"]`. `end_turn` and `stop_sequence` give `final_answer`; `tool_use` gives `final_answer` when `asksOwner`, else `commentary`; anything else `undefined`.
  - `asksOwner` is true when the message has an `AskUserQuestion` or `ExitPlanMode` block. For streamed messages track it for the root scope from `content_block_start`, reset at `message_start`; for a complete message read its own `content`.
  - Entries of `streamedTextByMessageId` get `turnId` and `phase?`; `ActiveTextBlock` gets `phase?`. In `message_delta`, root scope only and before the usage code: compute the phase. Set it on text blocks that are still open, and `closeTextBlock` includes it. For each closed `assistant_message` entry of the message, save it and emit an `item.upsert` with the whole item, `streaming: false` and the entry's own `turnId`.
  - An entry's `turnId` follows its item: `flushAmbiguousTurnBuffer` and `reattributeLiveUnstampedItems` update entries the way they update open blocks and tool items.
  - Emit through `emitEvent`, so buffering and re-attribution keep working.
  - `handleAssistantMessage`, root messages only, also computes a phase from its own `stop_reason` and `content`. An open block gets it for its close. A closed entry is re-emitted when its text or its mark changed, with the entry's `turnId`, not the frame's. A message that was never streamed carries it in its one upsert. An existing mark is never removed by a missing one.
  - Leave the key out when there is no mark.

- [ ] **Step 4: Run** the driver tests and `sdk-session-manager.test.ts`. All pass.

## Task 2: Folding

**Files:** modify `packages/session-ui/src/timeline/segments.ts`, `packages/session-ui/src/components/SdkTimeline.tsx`; tests `segments.test.ts`, `SdkTimeline.test.tsx`, `SdkSessionView.test.tsx` beside them.

**Produces**, in `segments.ts` (used by `SdkTimeline` only, so not added to `core.ts`):

```ts
export function findFoldedNoteIds(
    itemOrder: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): Set<string>;

export function buildTimelineSegments(
    itemOrder: readonly string[],
    itemKinds: readonly (SdkTurnItem["kind"] | undefined)[],
    foldedNoteIds?: ReadonlySet<string>, // default: none, as on the phone
): TimelineSegment[];

// WorkGroupSummary gains:
noteCount: number;
```

- [ ] **Step 1: Write failing tests in `segments.test.ts`.** `findFoldedNoteIds`, all in one turn unless stated:

| Items | Folded |
|---|---|
| commentary, command | the commentary |
| commentary alone, streaming or not | none |
| commentary, final answer | the commentary |
| final answer, command | none |
| no mark, command; no mark, reasoning | the unmarked one |
| no mark, no mark | none |
| no mark in turn 1, command in turn 2 | none |
| commentary, `user_message`, command | none |
| commentary with `generatedImages`, command | none |
| commentary with `![shot](/tmp/a.png)` in its text, command | none |
| commentary with `![shot][s]` and `[s]: /tmp/a.png`, command | none |
| commentary with `` `![shot](/tmp/a.png)` `` in code, command | the commentary |
| commentary with `textTruncated`, command | none (an image may be in the missing part) |
| commentary, `secret_request`, command | the commentary |

  `buildTimelineSegments(["c1","a1","c2","a2"], [command, assistant, command, assistant], new Set(["a1"]))` gives one work group `work:c1` with `c1, a1, c2` and `hasFollowingAssistant: true`, then item `a2`. Without the third argument the result is as before. The key comes from the group's first item that isn't a note, else its first item: `[a0 note, c1]` is `work:c1`.

  `summarizeWorkGroup` for note + command: `stepIds` is only the command, `noteCount` is 1, `preview` is "Ran command".

  An unmarked message folds as soon as a step follows, so two groups never stand on both sides of a message that folds later. No merging of open states is needed.

- [ ] **Step 2: Run** `bun test packages/session-ui/src/timeline/segments.test.ts`. The new tests fail.

- [ ] **Step 3: Implement in `segments.ts`.** `findIntermediateAssistantIds` stays for the phone with the same results. Both functions need its backward walk and turn boundaries, so move that walk into one private helper that calls back with each assistant message, whether work follows, and whether any agent item follows. `secret_request` counts as neither. Find images with `markdownImageSources` from `media/media-items.ts` (export it), and cache the answer per item object in a `WeakMap`: the function runs on every streamed chunk.

- [ ] **Step 4: Change `SdkTimeline.test.tsx`.**
  - Replace "renders intermediate thought-process…" with `folds a note into the steps around it`: `a1` "Checking `foo.ts` first.", `c1`, final `a2`. The note's text isn't in the DOM, "All done." is. After a click on the group its text is there inside `[data-work-note]`, before the command, with `text-muted-foreground`.
  - Replace "keeps live unclassified narration muted…" with `a live message shows normally and folds when a step follows`: before the command it has `text-foreground` and no `[data-work-note]`; after it the text is gone from the closed view and the header reads "Working · 1 step · Running command".
  - Add `an opened group stays open when a note and a step join it`, at its end and, through older history, a note at its front.
  - Add `a reply followed by background work in the same turn stays visible`: `final_answer`, command, `final_answer`; both texts visible at `text-foreground`.
  - Add `a group with only notes is called Notes`: commentary, finished reasoning, final answer. The header is "Notes" and it opens.
  - Add `folded notes hide with work details hidden`.

- [ ] **Step 5: Implement in `SdkTimeline.tsx`.**
  - Replace the `intermediateIdsKey` selector with one for `findFoldedNoteIds`, same string-key pattern, and pass the set to `buildTimelineSegments`.
  - Move the `assistant_message` branch of `TimelineItemLeafRow` into `AssistantMessage({ item, muted, … })` with its images and "Load full message". The leaf row uses it with `muted={false}`; drop the `intermediate` prop, its border and `data-assistant-intermediate`.
  - `WorkLogLeafRow` renders an `assistant_message` as `<div data-work-note="">` holding `AssistantMessage` with `muted`.
  - `WorkLogGroupRow` can open when `stepCount + noteCount > 0`. Its title is "Notes" when it isn't running and has only notes. It renders nothing only when both are 0 and it isn't running.

  - Images and HTML pages of a group stay outside its folding body, as today.

- [ ] **Step 6: Run at the same time:** the two test files above, `SdkSessionView.test.tsx`, and `packages/mobile/src/lib/feed-rows.test.ts` (unchanged). Known updates: the exact `summarizeWorkGroup` results gain `noteCount: 0`; session view tests change only where they relied on greyed notes.

- [ ] **Step 7: Checks and commit:** `feat(chat): notes between steps fold into them, replies stay visible`. Update `handoff.md`.
