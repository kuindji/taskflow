# Section 9 (Stage 2): Desktop full SDK session renderer (`SdkSessionPane`)

**Reads first:** `handoff.md`, `../2026-12-11-mobile-companion.md`, spec §5–§6.

**Goal:** Replace Stage 1's `SdkSessionPlaceholderPane` in `packages/ui` with a full desktop `SdkSessionPane` powered by `@taskflow/session-ui`, integrating `connection-registry.ts`, Taskflow themes, `openFileInApp` file links, and `ChangesPane` file selection.

## Task 1: Wire `@taskflow/session-ui` into `packages/ui`

- [ ] `packages/ui/package.json`: add `"@taskflow/session-ui": "workspace:*"`.
- [ ] `packages/ui/src/styles/global.css`: add `@source "../../../session-ui/src";` right below `@import "tailwindcss";` so Tailwind v4 compiles all utility classes from `@taskflow/session-ui`.
- [ ] `packages/ui/src/lib/sdk-transport.ts` (new):
  - Implement `createDesktopSdkTransport(backendId: string): SdkTransport` using `packages/ui/src/lib/connection-registry.ts`:
    - `sendRequest` -> `connectionRegistry.sendRequest(backendId, type, payload)`.
    - `subscribeEvents` -> registers `connectionRegistry.onEvent` for `MSG.SDK_SESSION_EVENT` and `MSG.SDK_SESSION_RESYNC`, filtering strictly by `eventBackendId === backendId`.
    - `onReconnect` -> wraps `connectionRegistry.onStatusChange(backendId, ...)` firing whenever status transitions to `connected: true` after a disconnect.

## Task 2: Replace `SdkSessionPlaceholderPane` with `SdkSessionPane` and add `ChangesPane` file selection

- [ ] `packages/ui/src/components/panes/ChangesPane.tsx` (and `packages/ui/src/stores/diff-store.ts` or tab props):
  - Add an optional `selectedFile?: string` / `focusFile(workspaceKey, filePath)` selection input so "Open Diff" from an SDK file-change card focuses the `ChangesPane` directly on that file.
- [ ] `packages/ui/src/components/workspace/SdkSessionPane.tsx` (new):
  - Wraps `<SdkSessionView>` from `@taskflow/session-ui` with:
    - Key `${backendId}:${sessionId}` and transport from `createDesktopSdkTransport(backendId)`.
    - Host callbacks:
      - `onOpenFile(filePath, line?)`: calls `openFileInApp` (`packages/ui/src/lib/open-file.ts`) with the session's owner workspace and `backendId`.
      - `onOpenDiff(filePath)`: opens/focuses the workspace's `ChangesPane` selected to `filePath`.
    - Interrupted state banner: shows **"Resume Session"** (`useSessionStore.getState().resumeSession(sessionId)`) and **"Close"** actions directly above the persisted `.sdk.jsonl` transcript.
    - Desktop keyboard ergonomics: `Cmd/Ctrl+Enter` submits composer, `Escape` triggers interrupt while a turn is running.
- [ ] `packages/ui/src/components/workspace/TabContent.tsx`:
  - Replace `<SdkSessionPlaceholderPane>` with `<SdkSessionPane>` for `tab.sessionMode === "sdk"`.
  - Remove `SdkSessionPlaceholderPane.tsx` and its Stage 1 test once replaced (no dead code or unused exports).
- [ ] `packages/ui/src/stores/session-store.ts`:
  - In `registerBackendReset("session-store", ...)`, call `useSdkSessionStore.getState().clearBackend(backendId)` so detached backends leave no stale SDK session state.

## Task 3: Tests & theme/visual check

- [ ] Write `packages/ui/src/components/workspace/SdkSessionPane.test.tsx` (happy-dom, run solo):
  - Renders streaming transcript and work log via `@taskflow/session-ui` against an injected fake `SdkTransport`.
  - Clicking a file path invokes `openFileInApp` with the owner workspace; clicking "Open diff" focuses `ChangesPane` on that file.
  - Interrupted session shows Resume button and invokes `resumeSession`.
  - Approving a pending tool request sends `MSG.SDK_SESSION_RESPOND_REQUEST`.
- [ ] Visual check via `taskflow-cli browser open` against a sandbox dev UI (`vite`) in at least two Taskflow themes (e.g., default dark + a light theme) confirming contrast, borders, code blocks, and generated Tailwind utilities from `@taskflow/session-ui`.

## Verification & commit

```bash
bun install
bun test packages/ui/src/components/workspace/SdkSessionPane.test.tsx
bun run --filter @taskflow/ui typecheck
bun run build:ui
bun run lint
bun fmt <changed files>
```

Commit message: `feat(ui): render SDK sessions in desktop UI using @taskflow/session-ui`
