# Section 5: Minimal Desktop UI and TUI support for SDK sessions

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §1 & §2.

**Goal:** Fulfill Stage 1's desktop and TUI requirements from TSK-11: keep SDK sessions visibly listed in the desktop sidebar and workspace tabs with live status dots, pending-request badges, and a Close button, render a lightweight placeholder pane instead of a terminal (zero PTY calls), carry `mode` through TUI's `SessionController` so `opentui/workspace.ts` selects a non-PTY pane before ever constructing a `SessionBridge`, and pin all TUI session launches and standalone actions explicitly to `mode: "cli"`.

## Task 1: Desktop store & sync awareness of `sessionMode` and per-backend pending counts

- [ ] `packages/ui/src/stores/session-helpers.ts`:
  - Add `sessionMode?: SessionMode` to `Tab`.
  - In `createSessionTab(session: SessionRef)`, copy `sessionMode: session.mode`.
- [ ] `packages/ui/src/stores/session-sync.ts`:
  - In `syncPaneTabs`, propagate `sessionMode: session.mode` and include it in the structural-sharing equality check.
- [ ] `packages/ui/src/stores/session-store.ts`:
  - Track `pendingRequestsBySession: Record<string, { backendId: string; count: number }>` so `registerBackendReset("session-store", ...)` drops only entries belonging to the detached `backendId`.
  - Update `createSession` to accept optional `mode?: SessionMode`, read `{ sessionId, mode }` from `SessionCreateResponse`, and set `sessionMode: mode` immediately on the optimistic `Tab` created by `addTab` (so Stage 2 SDK-default launches never flash a `TerminalPane` before refetch).
- [ ] `packages/ui/src/stores/session-subscriptions.ts`:
  - Subscribe to `MSG.SDK_PENDING_REQUESTS_CHANGED` (using `backendId` from `onEvent`) and fetch `MSG.SDK_PENDING_REQUESTS_LIST` on backend connect/reconnect so already-open approvals are reflected immediately.
  - When `MSG.SESSION_STATUS` arrives: check authoritative `payload.mode === "sdk"` (or matching tab `sessionMode === "sdk"`), updating `sessionStatus[sessionId]` directly and clearing/bypassing the 3-second PTY inactivity debounce timer.
- [ ] `packages/ui/src/components/workspace/close-tab.ts`:
  - In `requestCloseTab`, only call `destroyTerminal(tab.sessionId)` when `tab.sessionMode !== "sdk"`. Still call `closeTab(...)` (which sends `MSG.SESSION_CLOSE`).

## Task 2: Minimal Desktop UI listing and placeholder pane

- [ ] `packages/ui/src/components/workspace/SdkSessionPlaceholderPane.tsx` (new):
  - Clean centered card displaying agent logo (`AGENT_META[tab.type]`), session label, `SDK` badge, current status, pending-approval count if `> 0`, `cwd`, note `"Started for Mobile Companion. Open Taskflow on your phone to interact with this session."`, and a prominent **"Close Session"** button calling `onClose()`.
  - Zero `TerminalPane`, zero `SESSION_SNAPSHOT` / `SESSION_HISTORY` / `TERMINAL_RESIZE` calls.
- [ ] `packages/ui/src/components/workspace/TabContent.tsx`:
  - Before the `TerminalPane` branch, check `tab.sessionMode === "sdk"` and render `<SdkSessionPlaceholderPane>` instead of `<TerminalPane>`.
- [ ] `packages/ui/src/components/workspace/TabItem.tsx`:
  - When `tab.sessionMode === "sdk"`, show a subtle compact `SDK` tag (and small numeric indicator if `pendingCount > 0`) alongside `StatusDot`, rename-on-double-click, and close button.
- [ ] `packages/ui/src/components/sidebar/SessionBadge.tsx`:
  - Accept optional `mode?: SessionMode` and `pendingCount?: number`; render a compact `SDK` indicator when `mode === "sdk"`, wired from `TaskCard.tsx` and `ProjectGroup.tsx`.

## Task 3: TUI `SessionController`, `ActionRunner`, and `opentui/workspace.ts` non-PTY path

- [ ] `packages/tui/src/sessions/controller.ts`, `packages/tui/src/sessions/action-runner.ts`, and `packages/tui/src/opentui/app.ts`:
  - Preserve `mode?: SessionMode` on TUI's projected session model.
  - **Pin TUI launches to CLI:** every TUI `MSG.SESSION_CREATE` call (`controller.create`, `action-runner.ts` standalone actions, `app.ts` interactive launch) explicitly passes `mode: "cli"` so changing Stage 2's `defaultSessionMode` to `"sdk"` never turns TUI sessions into placeholders.
  - Before invoking `createBridge(session, owner)`, check `session.mode === "sdk"`: do **not** construct a `SessionBridge` for SDK sessions; keep a non-PTY entry so attach, owner switch, resize, input, and reconnect send zero PTY RPCs while `closeSession(sessionId)` (`MSG.SESSION_CLOSE`) still works.
- [ ] `packages/tui/src/opentui/workspace.ts` & `packages/tui/src/opentui/app.ts`:
  - Render a clean non-PTY status pane when the active session has `mode === "sdk"` (`"SDK session (<agent>) — managed from Mobile Companion. Press close shortcut to close."`) and append `[sdk]` in the TUI session list.

## Task 4: Unit tests

- [ ] Write `packages/ui/src/stores/session-sync.sdk.test.ts`: `sessionMode: "sdk"` round-trips through `syncOwnerTabs`, optimistic `createSession` uses `SessionCreateResponse.mode`, `MSG.SESSION_STATUS` with `mode: "sdk"` bypasses the 3-second inactivity timer, and `pendingRequestsBySession` reconciles on connect and resets per `backendId`.
- [ ] Write `packages/ui/src/components/workspace/SdkSessionPlaceholderPane.test.tsx` (happy-dom, run solo).
- [ ] Write `packages/tui/src/opentui/workspace.sdk.test.ts`: drives an SDK session through `openWorkspace` / `SessionController` across attach, owner change, resize, reconnect, and close asserting zero `SessionBridge` constructions and zero PTY RPCs while `SESSION_CLOSE` succeeds; also asserts TUI `ActionRunner.run` and `controller.create` send explicit `mode: "cli"`.

## Verification & commit

```bash
bun test packages/ui/src/stores/session-sync.sdk.test.ts
bun test packages/ui/src/components/workspace/SdkSessionPlaceholderPane.test.tsx
bun test packages/tui/src/opentui/workspace.sdk.test.ts
bun run --filter @taskflow/ui typecheck
bun run --filter @taskflow/tui typecheck
bun run lint
bun fmt <changed files>
```

Commit message: `feat(ui,tui): list SDK sessions with close support and pin TUI launches to CLI`
