# 3. Request panel and motion

Spec parts 4 and 5. Two tasks, one commit at the end.

## Task 5: Reveal

**Files:** create `packages/session-ui/src/utils/Reveal.tsx`, `Reveal.test.tsx`; modify `SdkTimeline.tsx`.

**Produces:**

```tsx
/** Opens and closes its content by height. */
export function Reveal(props: {
    open: boolean;
    /** Animate the first render, too. Default false. */
    appear?: boolean;
    /** Keep closed content mounted, so typed text survives. Default false. */
    keepMounted?: boolean;
    /** Closing has finished. */
    onClosed?: () => void;
    children: ReactNode;
}): ReactNode;
```

A grid going between `0fr` and `1fr` with a clipping, `min-h-0` child. Opening uses `EASE_OUT` from `AnimatedHeight.tsx`; the closing easing and its 300ms live here. Content opacity: in over 300ms after 60ms, out over 180ms. `appear` uses Tailwind's `starting:` variant. Closing ends by timer, not `transitionend`, so it also ends with reduced motion; reopening cancels it. Closed or closing content is `inert`. The child clips with `overflow: clip`, never `hidden`: a hidden box would become the scroller and break the sticky row in task 6.

- [ ] **Step 1: Write failing tests:** closing keeps the children for 300ms, then unmounts them and calls `onClosed` once; reopening at 100ms never calls it; `keepMounted` keeps an input's text through a close and reopen; closed content is `inert`.
- [ ] **Step 2: Run** `bun test packages/session-ui/src/utils/Reveal.test.tsx`; fails. Implement; passes.
- [ ] **Step 3: Use it for step groups** in `WorkLogGroupRow`, not kept mounted. The triangle becomes one "▸" that rotates 90° with the same timing. Timeline tests that check text after closing wait for the close to end. Opening a group doesn't scroll the chat, as today.

## Task 6: Panel

**Files:**
- Create `packages/session-ui/src/requests/request-panel.ts` with its test, `packages/session-ui/src/components/SdkRequestPanel.tsx` with its test.
- Modify the three cards in `packages/session-ui/src/components/` and their tests, `SdkSessionView.tsx` with its test, `core.ts`, `index.ts`, `packages/mobile/src/lib/feed-rows.ts`.

**Produces**, in `request-panel.ts`:

```ts
export type PanelRequest = SdkPendingRequest | SdkSecretRequestItem;
export function byCreatedAt(a: PanelRequest, b: PanelRequest): number; // moved from feed-rows.ts, exported from core.ts for it
export function panelRequestId(request: PanelRequest): string; // requestId, or a key request's id
export function panelRequestHeading(request: PanelRequest): { title: string; summary: string };
export function nextOpenRequest(
    previous: { ids: readonly string[]; openId: string | null },
    ids: readonly string[],
): string | null;
```

Headings:

| Request | Title | Summary |
|---|---|---|
| Question | "Has a question", or "Has 3 questions" | first question |
| Approval | the request's `title` | `command`, else `filePath`, else `detail`, else "" |
| Key | its `label` | the reason, or `SECRET_UNCONFIRMED_TEXT` when unconfirmed |

- [ ] **Step 1: Write failing tests for `nextOpenRequest`:**

| Previous ids, open | New ids | Open |
|---|---|---|
| none, null | a, b | a |
| a, b; a | b | b |
| a, b; b | a | a |
| a; a | a, b | a |
| a; null (collapsed by the owner) | a, b | null |
| a, b; null | b | null |
| a; null | c | c |
| a; a | none | null |

  Plus one test per heading row.
- [ ] **Step 2: Run, implement, run.**
- [ ] **Step 3: Turn the cards into forms.** Remove from each its outer border, fill, header and own collapsing; keep names, props, validation, labels for assistive tech and behaviour. Shared look, defined once in the new component file or a small styles file next to it:
  - Content padding 14px left and right. The last row is 32px high with 14px above and below it, buttons on the right. It is `sticky` at the bottom with the panel's fill, so it stays in view while the panel scrolls. An error (`role="alert"`) sits right above it and sticks with it. The forms have no scrolling of their own.
  - Main button: accent fill with `accent-button-foreground`; disabled: 7% foreground fill, muted text. Second button: 8% foreground.
  - Fields: 32px, 6% foreground, no border, 1px focus ring at 28% foreground.
  - **Question:** options are rows that reach 9px past the text on both sides, 8px radius, 5% foreground on hover, 8% when chosen, 2px apart. Radio and checkbox use the accent. The last question's custom field and Submit share the last row. With options, a custom field starts at the option names' left edge: 25px in.
  - **Approval:** the "•••" menu is closed whenever the form is disabled: it is drawn outside the form, so `inert` doesn't reach it. Deny, then the main allow button on the right; "•••" and "Add deny reason" on the left. The allow button uses the accent instead of green.
  - **Key:** single field, Decline, Save in one row, as today. The title moves to the panel's header, so a single field gets the label as its `aria-label`. The "who can read it" note and the form's own accessible name stay.
  - Tests that expect `min-h-[44px]` in the row now expect `h-8`. The "•••" menu's rows stay.
- [ ] **Step 4: Write failing tests for `SdkRequestPanel`:**

```tsx
export function SdkRequestPanel(props: {
    requests: readonly PanelRequest[]; // already in order
    respondingIds: ReadonlySet<string>;
    /** Why the last answer to a question or approval failed, by request id. A new object per failure. */
    responseErrors: ReadonlyMap<string, { message: string }>;
    onRespondApproval: SdkPendingApprovalCardProps["onRespond"];
    onSubmitUserInput: SdkPendingUserInputCardProps["onSubmit"];
    onAnswerSecret: (requestId: string, reply: SecretRequestReply) => Promise<void>;
    onOpenUrl: (url: string) => void;
}): ReactNode;
```

  - oldest open, others one line with their summary, `aria-expanded` right on each header
  - opening one collapses the other; typed text is still there after going back
  - a request that arrives while a custom answer is being typed: same form open, same text, focus still in the field
  - removing the open request keeps its content for 300ms, `inert`, and opens the next at once
  - removing the last one: the panel leaves the DOM after 300ms
  - a request that leaves and returns with the same id 100ms later is still there after 300ms; it counts as newly arrived, so a form opened meanwhile stays open
  - a collapsed request that leaves closes its line the same way, and is gone after 300ms
  - the first request in an empty panel animates in; ones there at the first render don't
  - a failed answer shows its error in its own form and keeps the text; answering another request or sending a message doesn't clear it, its next submit does
  - when it fails after the owner opened another request: with the focus in that other form nothing switches, and the failed one's line shows the error instead of its summary; else the failed one opens. Same for a key
  - leaving with the "•••" menu open closes the menu, and focus inside it counts as focus in the form
  - when the focused request leaves, focus goes to the next request's header, else to the prompt field; otherwise focus never moves
  - a key request turning from pending to unconfirmed keeps its place and shows a fresh form (`secretCardKey`)
- [ ] **Step 5: Implement it.** `data-testid="sdk-pending-requests-dock"` stays, and is absent when empty. Requests that left are kept for their closing. A leaving entry is disabled and its header is `inert` too; its timer is cancelled when its id returns. Mount the panel as soon as the chat has loaded, also with no requests: those present at its first render don't animate, later ones use `appear`. Each entry is an outer `Reveal` for arriving and leaving, holding a header button (icon in the accent, 600 weight title, summary that fades in when collapsed, arrow turning 180°) and an inner `Reveal` with `keepMounted` for the body. Entries are split by a 1px line at 8% foreground. Look: 32px inset, 16px top corners, fill `color-mix(in srgb, var(--background) 42%, var(--card))`, 8% foreground outline without a bottom edge.

  Height: at most 60vh, and it shrinks to the room the pane leaves above the input box. The panel is the only thing that scrolls; the sticky last row keeps Submit in view.
- [ ] **Step 6: Use it in `SdkSessionView`.** Merge `dockRequests` and `openSecretRequests` with `byCreatedAt`. Wrap the panel and `SdkComposer` in one block without a gap, so the panel's bottom touches the box's top edge; notices stay above the block. The question and approval handlers write to `responseErrors` instead of `actionError`; the key form keeps its own error and the panel hears of it through the rejected answer. A failed answer to a plan approval in the chat still uses `actionError`. Key the panel by `sessionKey`; leave it out when `readOnly`. Drop the unused card exports from `index.ts`.
  Known test changes: "collapses to its first question and keeps the answers" moves to the panel's tests; "what is typed stays in its card…" checks header order by `createdAt`, so key a comes before the approval; in `SdkSecretRequestCard.test.tsx` title assertions move to the panel's tests, the field is found by `aria-label`; "Save sends the answer…" expects an `inert` form first and none after the close.
- [ ] **Step 7: Run at the same time**, one file per command: all six component tests in `packages/session-ui/src/components/` that changed, `packages/mobile/src/lib/feed-rows.test.ts`.
- [ ] **Step 8: Look** at it in the throwaway page (see `handoff.md`), against the preview, in Baby Sleep, Journal Dark and Journal Light: each kind, all three together, collapsed, a question with 12 options, a 400px wide pane, a 420px high pane with that question, two collapsed headers, an error notice and four lines typed in the input box (Submit visible). Measure the last row with the last option hovered: 14px above, below and right. Check that a chat scrolled to the end stays there while the panel opens, that one scrolled up doesn't move, and that reduced motion has no movement. Then once in the real app in the background, without raising its window.
- [ ] **Step 9: Checks and commit:** `feat(chat): questions, keys and approvals come out from behind the input box`. Update `handoff.md`, delete the throwaway page, set TSK-80 and TSK-81 to in review with a short log entry.
