# Section 7: Shared `@taskflow/session-ui` package

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §2 & §5.

**Goal:** Build the reusable `@taskflow/session-ui` React 19 + Tailwind v4 + Zustand workspace package with buffer-and-merge subscribe/resync, `MSG.SDK_SESSION_HISTORY_PAGE` loading, memoized completed-block streaming markdown, collapsible work log, typed tool call cards with paginated detail loading, interactive approval (`allow_once` / `allow_session` / `allow_always` / `deny`) / user-input / plan cards, and prompt composer, wired into `.oxlintrc.json` and carrying the upstream `t3code` MIT license notice.

## Task 1: Workspace scaffold, lint config, and third-party license notice

- [ ] Create `packages/session-ui/package.json` (`name: "@taskflow/session-ui"`, `private: true`, `type: "module"`, exports `./src/index.ts`, script `typecheck: "bun check"`), `packages/session-ui/tsconfig.json` (extends `../../tsconfig.base.json`, `jsx: "react-jsx"`).
- [ ] Dependencies: `@taskflow/shared: "workspace:*"`, `react`, `react-dom`, `zustand`, `radix-ui`, `clsx`, `tailwind-merge`, `react-markdown`, `remark-gfm`, `remark-math`, `rehype-katex`, `katex`, `react-syntax-highlighter` (matching exact versions in `packages/ui/package.json`).
- [ ] `.oxlintrc.json`: extend the browser environment override (`L208–210`) and React rules override (`L213–229`) globs to include `packages/session-ui/src/**/*.ts` and `packages/session-ui/src/**/*.tsx`.
- [ ] `THIRD_PARTY_LICENSES.md` (repo root, distributed in Electron `extraResources` and copied into the served PWA in Section 8): include the full upstream MIT copyright and permission notice from `t3code` (`33ee8713bd5d177395588e7016f64c027e4b4c8c/LICENSE`).
- [ ] Define `packages/session-ui/src/types.ts`:
  - `SdkTransport`:
    ```ts
    export interface SdkTransport {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes>;
        subscribeEvents(handler: (event: WsEvent) => void): () => void;
        onReconnect?(handler: () => void): () => void;
    }
    ```
  - `SdkSessionHostCallbacks`: optional `{ onOpenFile?: (path: string, line?: number) => void; onOpenDiff?: (path: string) => void }`.

## Task 2: Zustand SDK session store with buffer-merge subscribe/resync & history paging

- [ ] `packages/session-ui/src/store/sdk-session-store.ts` (new):
  - Keyed by `sessionKey = `${backendId}:${sessionId}``.
  - State per subscribed session:
    - `connectionState: "loading" | "ready" | "error"`
    - `generation: string | null`, `lastSequence: number`, `hasMoreHistory: boolean`, `historyCursor?: string`, `loadingHistory: boolean`
    - `snapshotMeta` (`agentType`, `state`, `turnStatus`, `activeTurnId`, `model`, `effort`, `permissionMode`, `usage`)
    - `itemOrder: string[]` (changes only on item add/remove/prepend, never on text deltas)
    - `itemsById: Record<string, SdkTurnItem>` (leaf rows subscribe via `useStore(s => s.sessions[key]?.itemsById[itemId])`)
    - `pendingRequests: SdkPendingRequest[]`
  - **Buffer-merge subscribe & contiguous-sequence resync protocol:**
    1. Attach the `MSG.SDK_SESSION_EVENT` listener BEFORE calling `MSG.SDK_SESSION_SUBSCRIBE`, placing incoming events for `sessionId` into an in-memory `pendingBuffer` while the RPC is in flight.
    2. When `MSG.SDK_SESSION_SUBSCRIBE` resolves with `{ kind: "snapshot", snapshot }` or `{ kind: "delta", generation, events, lastSequence }`, apply it, then drain `pendingBuffer` strictly in **contiguous** sequence order (`event.sequence === lastSequence + 1`, dropping any `<= lastSequence`).
    3. Advance `lastSequence` ONLY on contiguous events (`event.sequence === lastSequence + 1`). If ANY sequence gap (`event.sequence > lastSequence + 1`) is detected OR the server emits `MSG.SDK_SESSION_RESYNC` naming `sessionId`, immediately request a **fresh full snapshot** (`MSG.SDK_SESSION_SUBSCRIBE` omitting `afterSequence`) so a dropped `request.opened` approval frame can never be skipped permanently!
    4. On `transport.onReconnect`, run the buffer-merge subscribe cycle with cached `{ afterGeneration, afterSequence }`.
  - Actions:
    - `subscribe`, `unsubscribe`, `clearBackend(backendId)`.
    - `loadOlderHistory(key, transport, sessionId)`: calls `MSG.SDK_SESSION_HISTORY_PAGE` (`{ sessionId, cursor: historyCursor }`), prepends older items into `itemOrder`/`itemsById` (deduping by ID), and updates `historyCursor` / `hasMoreHistory`.
    - `sendPrompt`, `interrupt(force?)`, `respondRequest`, `setConfig`.
    - `loadItemDetail(key, transport, sessionId, itemId, field)`: fetches bounded chunks via `MSG.SDK_SESSION_ITEM_DETAIL` (`field: "output" | "diff" | "content" | "text" | "markdown"`, `offset`, `limit: 128 * 1024`) and patches the complete field into `itemsById[itemId]` clearing `*Truncated`.
- [ ] Write `packages/session-ui/src/store/sdk-session-store.test.ts` covering:
  - Live approval event arriving **before** the `MSG.SDK_SESSION_SUBSCRIBE` response resolves is buffered and merged cleanly (never lost or duplicated!).
  - Dropped `request.opened` (e.g. seq 5 dropped, seq 6 delivered) detects the sequence gap, does NOT advance `lastSequence` to 6, and triggers a fresh full snapshot (omitting `afterSequence`) that restores the missing approval!
  - `afterGeneration` mismatch forcing snapshot; `afterSequence` delta resume; `SDK_SESSION_RESYNC` forces fresh full snapshot.
  - `loadOlderHistory` calling `MSG.SDK_SESSION_HISTORY_PAGE` and prepending older retained items cleanly.
  - `item.delta` leaving `itemOrder` referentially unchanged; paginated `loadItemDetail`; `clearBackend`.

## Task 3: Streaming markdown and selectively ported t3code primitives

Every file adapted from `t3code` carries `// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): <path>` at the top.

- [ ] `packages/session-ui/src/markdown/markdownFragments.ts` & `markdownStreamBlocks.ts`: port `markdownStreamBlocks.ts` AND its `markdownFragments` helper from `t3code/apps/web/src/components/chat/` for memoized completed-block rendering.
- [ ] `packages/session-ui/src/markdown/SdkMarkdown.tsx`: renders completed blocks wrapped in `React.memo` and re-parses only the trailing streaming block via `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + syntax-highlighted fenced code blocks with Copy button.
- [ ] `packages/session-ui/src/components/WorkLog.tsx`, `DiffStatLabel.tsx`, `CommandOutputPanel.tsx`, `FileReadResult.tsx`, `FileSearchResults.tsx`: adapt clean presentational primitives from `t3code/apps/web/src/components/chat/` (plain props, Taskflow CSS tokens, no `gt-react`, no Effect atoms).
- [ ] `packages/session-ui/src/components/SdkToolCallCard.tsx`: dispatches `command_execution`, `file_change`, `file_read`, `file_search`, `tool_call`, and `todo_list`, wiring `onOpenFile`, `onOpenDiff`, and "Load full output/diff/content" via `loadItemDetail`.

## Task 4: Timeline, interactive request cards, plan card, and composer

- [ ] `packages/session-ui/src/components/SdkPendingApprovalCard.tsx`: Radix UI card adapting `t3code`'s primary/overflow button layout, rendering buttons strictly from `request.options`:
  - `"allow_once"` -> `"Allow once"`
  - `"allow_session"` -> `"Allow for session"`
  - `"allow_always"` -> `"Always allow"` (distinct truthful label for ACP persistent grants!)
  - `"deny"` -> `"Deny"` (with optional reason input)
  44 px minimum touch target height.
- [ ] `packages/session-ui/src/components/SdkPendingUserInputCard.tsx`: multi-question prompt card (single-select, multi-select, custom free-text answer, Submit).
- [ ] `packages/session-ui/src/components/SdkProposedPlanCard.tsx`: collapsible markdown plan preview with Copy button and truncated-markdown loader (`loadItemDetail(..., "markdown")`). When a linked `requestKind === "plan"` pending approval is active, renders **"Approve & implement"** (`allow_once`) and **"Request changes"** (`deny` + feedback message) directly on the plan card.
- [ ] `packages/session-ui/src/components/SdkTimeline.tsx`:
  - Renders a **"Load older messages"** trigger at the top when `hasMoreHistory` is true (calling `loadOlderHistory`).
  - Groups consecutive `reasoning` + tool items between assistant messages into collapsible `WorkLog` groups (auto-expanded with live preview while running, auto-collapsed once assistant responds; user toggle overrides).
  - Auto-follows tail while pinned to bottom; pauses on upward scroll with a "Jump to latest" pill.
- [ ] `packages/session-ui/src/components/SdkComposer.tsx`: auto-growing textarea (`text-base` / 16 px on small screens), Send, Interrupt / Force Stop (offers Force Stop after 10 s), and compact model / effort / permission mode selector bar wired to `setConfig`.
- [ ] `packages/session-ui/src/components/SdkSessionView.tsx`: composes `SdkTimeline`, pending request dock, and `SdkComposer`.
- [ ] Export public API from `packages/session-ui/src/index.ts`.

## Task 5: Unit tests (happy-dom, run solo per file)

- [ ] `packages/session-ui/src/markdown/markdownStreamBlocks.test.ts`
- [ ] `packages/session-ui/src/components/SdkPendingApprovalCard.test.tsx` (verifies `allow_session` vs `allow_always` button rendering strictly matches `request.options`)
- [ ] `packages/session-ui/src/components/SdkPendingUserInputCard.test.tsx`
- [ ] `packages/session-ui/src/components/SdkProposedPlanCard.test.tsx`
- [ ] `packages/session-ui/src/components/SdkSessionView.test.tsx` (snapshot render, streaming delta, `SDK_SESSION_RESYNC`, "Load older messages" paging, work log collapse, paginated `loadItemDetail`, composer `setConfig`)

## Verification & commit

```bash
bun install
bun test packages/session-ui/src/store/sdk-session-store.test.ts
bun test packages/session-ui/src/markdown/markdownStreamBlocks.test.ts
bun test packages/session-ui/src/components/SdkPendingApprovalCard.test.tsx
bun test packages/session-ui/src/components/SdkPendingUserInputCard.test.tsx
bun test packages/session-ui/src/components/SdkProposedPlanCard.test.tsx
bun test packages/session-ui/src/components/SdkSessionView.test.tsx
bun run --filter @taskflow/session-ui typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(session-ui): add shared SDK session renderer package`
