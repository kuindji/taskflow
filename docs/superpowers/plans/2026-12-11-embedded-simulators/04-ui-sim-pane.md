# Section 4: UI store, shared tab sync, `SimPane`, and multi-backend close wiring

**Goal:** Sync backend-owned simulator tabs cleanly across multiple backends and split panes, render interactive DPR-aware video + input in `SimPane`, and route close and stream requests to the tab's originating backend.

## Tasks

### 4.1 Extract shared registry tab sync helper

- Create `packages/ui/src/stores/registry-tab-sync.ts` extracting the common reconciliation logic currently in `browser-tab-sync.ts`:
  - Matches existing tabs by `(tabKey, backendId)` across all workspaces (including split workspaces `base:right`), preserving split placement when a tab is moved across panes.
  - Updates changed labels/metadata in place.
  - Removes tabs belonging to `backendId` that disappeared from that backend's list (and never removes tabs owned by a different backend!), falling back `activeTabByWorkspace` to `next.at(-1)?.id ?? ""`.
  - Places new tabs in `workspaceKeyFor(scope)` and activates them when `!initial && !knownIds.has(id)`.
- Refactor `packages/ui/src/stores/browser-tab-sync.ts` to use `registry-tab-sync.ts` (all existing `browser-tab-sync.test.ts` cases must stay green).

### 4.2 Sim tab store, sync, rekey, primary change, and backend reset

- Add `rekey(fromId: string, toId: string)` support to `createSlices` in `packages/ui/src/lib/backend-scope.ts` (moves any slice stored under `fromId` to `toId`, tagging entries with `toId` without duplicating if `toId` already exists).
- Create `packages/ui/src/stores/sim-tab-store.ts` mirroring `browser-tab-store.ts`:
  - Uses `createSlices<SimTabListResponse>()`, `fetchSimTabs(backendId)`, `rekeyBackend(fromId, toId)`, `onEvent(MSG.SIM_TABS_LIST, ...)`, and `registerBackendReset("sim-tab-store", ...)`.
- Create `packages/ui/src/stores/sim-tab-sync.ts` on top of `registry-tab-sync.ts`:
  - Maps each `SimTab` from `backendId` to `Tab`:
    - `id: "sim:${tab.id}"` (UUID globally unique across backends) paired with `simTabId: tab.id` and `simBackendId: backendId`!
    - `type: "sim"`
    - `label: tab.label`
  - Export `rekeySimTabs(state, fromId, toId)` which updates `tab.simBackendId` from `fromId` to `toId` across all workspaces (preserving tab order, split-pane placement, and `activeTabByWorkspace`) without creating duplicate tabs.
- Update `packages/ui/src/stores/session-helpers.ts`:
  - Add `"sim"` to `Tab["type"]`, `simTabId?: string`, and `simBackendId?: string` to `Tab`.
- Update `packages/ui/src/stores/session-subscriptions.ts`:
  - Rename `browserWorkspaceKey` to `tabScopeWorkspaceKey`.
  - Subscribe to `useSimTabStore` AND `onPrimaryChange` (mirroring browser tabs AND removing master sim tabs owned by the previous primary when primary switches!).
- Update `packages/ui/src/stores/backend-store.ts`:
  - Call `useSimTabStore.getState().fetchSimTabs(id)` alongside `fetchBrowserTabs(id)` on backend ready.
  - At the `rekeyConnection(fromId, toId)` site in `backend-store.ts`, perform the identity migration atomically from subscribers' perspective:
    1. First retag `useSessionStore` tabs via `rekeySimTabs(state, fromId, toId)` so every tab's `simBackendId` is already `toId` (preserving split-pane placement and `activeTabByWorkspace`).
    2. Then call `useSimTabStore.getState().rekeyBackend(fromId, toId)` which moves the slice from `fromId` to `toId` and marks `rekeyingFrom: fromId` (or records the migration in the store update) so the `session-subscriptions.ts` subscriber skips treating the vanished `fromId` slice as a tab removal!
  - Test the real `useSimTabStore` + `session-subscriptions` rekey path end-to-end with an active simulator tab placed in the right split pane (`workspaceKey:right`) to prove neither split placement nor active tab is lost.
- Update `packages/ui/src/stores/session-store.ts`:
  - In `closeTab(workspaceKey, tabId)`, when `tab?.simTabId`, send `MSG.SIM_TAB_CLOSE` to `tab.simBackendId ?? workspaceBackendId(workspaceKey)` (using the originating backend so multi-backend or primary-switch scenarios always close on the right backend!).
  - In `registerBackendReset("session-store", ...)`, keep `tab.simTabId` tabs intact alongside `tab.browserTabId` tabs during workspace key purge (so `sim-tab-store`'s own backend reset drops only the detached backend's sim tabs without collateral loss!).
  - Do not persist `simTabId` tabs in local tab restore snapshots.

### 4.3 Tab styling and `TabContent` wiring

- Update `packages/ui/src/components/workspace/tab-constants.ts`:
  - Add `sim: "text-muted-foreground"` to `tabVariants`.
- Update `packages/ui/src/components/workspace/TabContent.tsx`:
  - Render `<SimPane simTabId={tab.simTabId} backendId={tab.simBackendId} visible={isActive} />` for `case "sim":`.
  - Keep `"sim"` in `isAlwaysMounted` inside `<Activity mode={isActive ? "visible" : "hidden"}>` so tab switching is instant while `SimPane` closes its stream WS whenever `!visible`.
- No manual "Open Simulator" button or menu item anywhere in UI.

### 4.4 Implement `SimPane` (`packages/ui/src/components/panes/SimPane.tsx`)

- Connects to `${wsOrigin}/sim/${simTabId}/stream` using `originFor(backendId)` and `tokenFor(backendId)` with WebSocket subprotocols `["taskflow", "taskflow.auth." + token]` (and reconnect backoff while `visible` and tab exists in store).
- Tracks `socketGeneration` ref:
  - Increments on every connect/disconnect/unmount.
  - Before drawing an async `createImageBitmap(...)`, checks `generation === socketGeneration.current`; if stale, calls `bitmap.close()` and discards it.
  - Drops intermediate incoming frames while a decode is in flight, keeping only the single latest pending frame to decode next.
- Toolbar (reusing `Toolbar`, `Button`, `PenIcon` — zero direct `lucide-react` imports):
  - Left: platform label (`iOS` / `Android`), `deviceName`, and clickable `deviceId` pill that copies `deviceId` to clipboard.
  - Right: Home (`button: "home"`), Back (`button: "back"`, Android only), App Switch (`button: "app-switch"`, Android only), Lock (`button: "lock"`), Rotate Left / Right (`rotate`, Android only for now unless iOS rotation is wired).
- Canvas viewport, resize repaint, and DPR/aspect-ratio math (pure helpers in `packages/ui/src/components/panes/sim-geometry.ts`):
  - `fitRect(containerW, containerH, contentW, contentH)`: computes exact fitted CSS rectangle preserving aspect ratio.
  - `clientPointToNormalized(clientX, clientY, fittedRect)`: maps pointer coordinates against the fitted image's CSS rectangle (clamped to `[0, 1]`).
  - Sizes `<canvas>` CSS width/height to the fitted rectangle and backing store pixels to `Math.round(cssW * dpr)` × `Math.round(cssH * dpr)` for crisp Retina rendering.
  - Retains the latest decoded `ImageBitmap` in a ref (closing the previous bitmap only when replaced by a newer frame or on unmount) and immediately redraws it onto the canvas whenever container layout or `devicePixelRatio` resizes the canvas backing store, so static screens never go blank when dragging a split divider.
  - Tracks `currentGeometryEpoch` from the last drawn frame and attaches it to every `touch` and `scroll` input message!
- Input handlers:
  - `onPointerDown` (captures pointer, focuses canvas, sends `touch` `"down"`)
  - `onPointerMove` (while down, sends `touch` `"move"`)
  - `onPointerUp` / `onPointerCancel` (releases pointer, sends `touch` `"up"`)
  - `onWheel` (`preventDefault`, sends `scroll`)
  - `onKeyDown` / `onKeyUp` (when canvas focused; tracks locally forwarded held keys in a `Map<string, string>`; lets `Cmd/Ctrl+W`, `Cmd/Ctrl+1..9`, and Taskflow app shortcuts bubble; handles paste via `onPaste` sending `text`).
  - `onBlur`: flushes `key: up` for every locally held key (and releases any active touch) so clicking a toolbar button while holding Shift never strands modifier state in the guest.
- Status overlays: booting spinner while `state === "booting"` before first frame; error overlay on `state === "error"`.

## Tests

- `packages/ui/src/stores/sim-tab-store.test.ts`
- `packages/ui/src/stores/sim-tab-sync.test.ts` (including two backends attached, split pane preservation, primary switch, detach, and rekey)
- `packages/ui/src/components/panes/SimPane.test.tsx` (fitted rect + DPR sizing, pointer normalization, stale decode generation discard, canvas resize redraw after a single static frame, focus blur releasing held Shift/keys when clicking a toolbar button, toolbar buttons, visibility disconnect/reconnect, booting/error states)
- `packages/ui/src/stores/browser-tab-sync.test.ts`, `session-subscriptions.test.ts`, `no-lucide.test.ts` all pass.

## Verification

- `bun test packages/ui` passes.
- `bun run --filter @taskflow/ui typecheck` passes.
