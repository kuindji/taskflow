# Section 2: Desktop

Run React component tests one file at a time: `mock.module` leaks between files.

## Task 2.1: Store

**Files:**
- Modify: `packages/ui/src/stores/session-store.ts`, `session-subscriptions.ts`, `sdk-session-visits.ts`
- Test: `session-sync.sdk.test.ts`, `session-subscriptions.test.ts`, `sdk-session-visits.test.ts`; the fixtures in `components/workspace/SdkSessionPane.test.tsx` and `TabItem.test.tsx` change with the types; run both

**Consumes:** `UnseenOutcome` and the wire fields of Section 1.

**Produces:**

```ts
interface PendingRequests {
    backendId: string;
    count: number;
    kind: SdkPendingAttentionKind | null;
    since: string | null;
}
pendingRequestsBySession: Record<string, PendingRequests>;
sdkOutcomes: Record<string, UnseenOutcome>;
setPendingRequests(sessionId: string, pending: PendingRequests): void; // replaces setPendingRequestCount; count <= 0 removes
setSessionStatus(sessionId, status, outcome?: UnseenOutcome | null): void; // as now: undefined leaves the outcome alone
```

The existing clean-up of both maps then also covers the new values. An unchanged value must not produce a new object, so nothing re-renders for nothing: compare all fields. Visits compare and send `outcome.id`. An outcome whose id is the same but whose `at` arrives later replaces the old one and is not visited twice.

- [ ] **Step 1: Failing tests:** a pending event stores kind and since; a second one that differs only in `since` updates the entry; the same event again keeps the same state object; an event without `kind` and `since` stores nulls; a status event stores `{ id, at }`, and `at: null` without `outcomeAt`; `fetchPendingRequests` fills both from the list, and drops a chat that was waiting before and isn't in the new list; the visit payload is `{ sessionId, outcome: "o1" }`, sent once when only `at` changes.
- [ ] **Step 2:** `bun test` on each file → the new ones fail.
- [ ] **Step 3:** Implement. **Step 4:** They pass, `bun run typecheck` passes.
- [ ] **Step 5:** Commit `feat(ui): keep why and since when a chat waits`.

## Task 2.2: Rows

**Files:**
- Create: `packages/ui/src/components/sidebar/attention-rows.ts` + `attention-rows.test.ts`

**Produces:**

```ts
interface AttentionRow {
    backendId: string;
    owner: SessionOwnerRef;
    sessionId: string;
    type: SessionRef["type"];
    label: string;
    /** "Project / Task", "Project" or "Master Workspace"; after "Machine · " when rows span machines. */
    place: string;
    attention: Attention;
}
export function buildAttentionRows(input: {
    projects: readonly Scoped<Project>[];
    tasks: readonly Scoped<Task>[];
    /** The primary machine's Master chats: the "master" workspace's tabs, both panes. */
    masterTabs: readonly Tab[];
    primaryId: string | null;
    liveIds: readonly string[];
    machines: readonly Pick<MachineState, "id" | "displayName">[];
    sessionStatus: Partial<Record<string, SessionStatus>>;
    pending: Record<string, PendingRequests>;
    outcomes: Record<string, UnseenOutcome>;
}): AttentionRow[];
```

Only machines in `liveIds`: an offline machine's data is old, as with dev servers. Tasks include subtasks and exclude archived ones. A task's name falls back to its description, then "Untitled". A task whose project isn't loaded yet is left out, since it can't be opened.

- [ ] **Step 1: Failing tests:** a project chat, a task chat, a subtask chat and a Master chat each give the right `owner` and `place`; CLI and idle ones give nothing; order as in the Global Constraints, across two machines; the machine name appears only when the rows span two, not when two are merely attached; an offline machine gives no rows; an archived task gives none.
- [ ] **Step 2:** Run → fails. **Step 3:** Implement on `attentionOf` and `sortByAttention`. **Step 4:** Passes.
- [ ] **Step 5:** Commit `feat(ui): list the chats that need attention`.

## Task 2.3: Button and popup

**Files:**
- Create: `packages/ui/src/components/sidebar/AttentionPopover.tsx` + `AttentionPopover.test.tsx`, `packages/ui/src/hooks/useMinuteClock.ts` (moved out of `components/limits/WeeklyLimitsCard.tsx`)
- Modify: `TaskSidebar.tsx`, `components/pen-icons/plugin-icons.ts` and `plugin-components.ts`

**Produces:** `export function AttentionButton()`, and the icon name `attention` → `["lucide", "message-circle-warning"]`, which Section 3 also uses.

`AttentionButton` follows `DevServerButton`: it renders nothing with no rows unless its popup is open, and has the same button size and badge position, with `bg-warning text-warning-foreground` and the count. Popup: `side="right" align="end" sideOffset={8} className="w-80 p-0"`, header "Attention", list `max-h-80 overflow-y-auto`, and "Nothing needs you right now." when it empties while open. `TaskSidebar` places it right after the notifications popup.

A row is one button: `StatusDot` (`attention` for finished, else `input`), agent icon, label, and `shortElapsed` at the right when there is a time; under it the place; under that the reason, in the warning colour unless it is "your turn". A click calls `openSession(row.backendId, row.owner, row.sessionId)` and closes the popup. Select each store slice with its own selector, and build the rows in `useMemo`.

- [ ] **Step 1: Failing tests:** no rows → no button; one waiting chat → a button labelled "Attention" with "1"; opened → label, place, reason and time; clicking the row activates that session's tab and closes; the last row going away while open shows the empty text and keeps the popup.
- [ ] **Step 2:** `bun test packages/ui/src/components/sidebar/AttentionPopover.test.tsx` → fails.
- [ ] **Step 3:** Implement. **Step 4:** It passes, as do the pen-icon tests and `bun run typecheck`; `bun run build:ui` succeeds.
- [ ] **Step 5:** Commit `feat(ui): attention popup next to the bell`.

By eye: headless Chrome against a sandboxed backend, as described in `handoff.md`, in one dark and one light theme, and at the narrowest sidebar width with every toolbar button showing.
