# TSK-22 handoff (state file)

## Status

- Plan written 2026-12-18. Sol plan review: R1 (3 P1, 5 P2, 2 P3) folded in. R2 (5 P1, 4 P2, 1 P3) led to a simpler contract: the wire status vocabulary stays the same, `input` is derived on the client from pending counts, and visits target an opaque unseen-outcome id. R3: the earlier blockers are resolved; 1 P1 (desktop backend-id rekey) was removed by dropping the ownership check; P2s folded in; the P3 stale-list ordering is accepted as a known limitation (`02-desktop.md`). R4 found no P1s. Its P2s and P3s are folded in: moves of closing sessions are rejected, visits are gated on view readiness, `sent` keys are evicted on clear, and mixed-version fixtures are added. Recovery after a failed nested owner drain is an accepted known limitation (`01-backend.md`). The plan is ready for implementation.
- Section 1 (backend) is DONE: `ccf1f2c9` (plan commit `e57ad7a5`). The backend suite passes (2097 tests). In Sol's review the only finding was the client typecheck gap, which Sections 2 and 3 closed.
- Section 2 (desktop) is DONE: `e79c4f05` (input status, null clears, outcomes in the store), `ab32f85c` (visit sender) and `63b38e0c` (Sol review fixes). Sol review (gpt-6.2-sol, Mode B over the two feature commits): 0 P1, 2 P2, 3 P3. Fixed: a list now clears SDK sessions known only from a live event; the browser-mode focus fallback follows focus/blur, not only visibility; `getTaskStatus` counts the right split pane. Not fixed: see "Section 2 facts".

- Section 3 (mobile) is DONE: `6c8081d4` (input status, labels, dots, null clears, outcomes in the store), `62feb92b` (visit hook, `readyEpoch`) and `9978e47b` (Sol review fixes). All mobile and mobile-core test files pass one at a time; both typechecks and oxlint are clean. iPad simulator checks 1–6 pass (see "Section 3 facts").

- Section 4 is DONE. The desktop check ran against a sandbox backend, in the browser renderer driven by headless Playwright, with a real Claude SDK session. All checks pass: attention on a finish elsewhere, cleared on view, still cleared after a reload, no dot when it finishes while viewed, kept while unfocused and cleared on focus, and input kept while viewed and gone once resolved. Tray state was checked through `/api/tray-state`. The final Sol review of the whole feature found 2 P2 and 1 P3. Both P2s are fixed in `584b873a`. A remounted view no longer visits before its resubscribe lands: session-ui's `syncing` flag, plus a live recheck of `synced` on mobile. The desktop list now drops SDK statuses of tabless sessions that reported attention without an outcome. The P3 is accepted (see the known limitations below). Workspace typecheck and lint are clean.

## Next step

None for agents. The owner reviews and tries it out. TaskTray TSK-22 is in-review.

## Known limitations (accepted)

- Desktop: a stale pending-list reply can bring back `attention` on a tab that isn't on screen until it is viewed (`02-desktop.md`).
- A failed nested owner drain can leave a phone showing a cancelled request until it reconnects (`01-backend.md`).
- Mobile keeps the status and outcome entries of a session that moved to master and was closed there, until the app reloads its data. These entries are invisible and a few bytes each (final-review P3).
- Desktop: after a remote backend's id is rekeyed at confirmation, the session's ownership stays with the old id (this predates the feature).
- Old TestFlight build 0.1.0 shows `input` as idle until a new build is uploaded. Uploading one needs the owner's go.

## Owner decision (verbatim, 2026-12-18)

"Keep cli versions as is. For sdk, I would separate 'user input' and keep everything else as attention (internally, you can have t3code statuses). 'User input' persists until input. Attention resets on focus."

## Why (investigation summary)

- **Before this change:** SDK `attention` stuck forever. `getGlobalSessionStatus` returned `attention` for any session with turns, even after a resume, and only a new turn cleared it. Approvals, questions and finished turns all showed the same amber dot. CLI `attention` (3 s quiet output) cleared on focus via `setActiveTab` and window focus.
- **t3code (main 9fee7d71, 906 commits past the pinned 8f52da1d):** `resolveThreadStatusPill` in `apps/web/src/components/Sidebar.logic.ts` checks, in order: Pending Approval, Awaiting Input, Connecting, Working, Failed, Plan Ready, Completed. Completed and Failed are "unseen": the run's `completedAt` is later than the server-held `lastVisitedAt`. A thread counts as visited while it is open in a visible, focused window (`client-runtime/src/state/threadVisits.ts`). Pending states are never cleared by viewing.
- **Mapping chosen:** a pending request shows as `input`, derived on the client: an SDK session with pending > 0. An active turn shows as `working`. An unseen completion or error shows as `attention`, carrying a UUID outcome id. Anything else has no status. An interrupted turn doesn't raise attention, matching t3code. The "seen" state lives in memory on the backend; a resumed session starts seen. The wire `SessionStatus` vocabulary doesn't change, apart from `null`, so older clients keep working.

## Facts for implementers

- Dev backend sandbox, t3code clone and test quirks: see `../2026-12-16-native-mobile-app/handoff.md` "Facts for the next step". Run UI tests one file at a time.
- Shared worktree: other T3 threads work here too (TSK-15/16/17/18/19/20/21). Stage your own files by path, scope `bun fmt`, and don't fix their failing files.
- The TUI shows SDK sessions only as placeholder tabs. It needs no change.
- `lastSequence` restarts per generation, which is why outcomes are identified by a UUID rather than a sequence watermark.

## Section 1 facts (for Sections 2 and 3)

- The wire contract is exactly the one in `01-backend.md`. On the manager side, the public API is `getUnseenOutcomeId`, `getUnseenOutcomes(principal)`, `publishCurrentStatus(id, "all" | {clientId})` and `visit(id, outcome, ctx)`. `visit` replies `{ ok: true }` and then sends the requester a `SESSION_STATUS` and an `SDK_PENDING_REQUESTS_CHANGED` snapshot.
- `@taskflow/shared` exports `displaySessionStatus`, `aggregateDisplayStatus` and `DisplaySessionStatus` (`packages/shared/src/utils/display-status.ts`).
- A status broadcast for an SDK session is suppressed until the session is published, and while it is closing or closed. Pending-count broadcasts are not gated on publication; they are suppressed only while closing.

## Section 2 facts (for Section 4)

- Visit sender: `packages/ui/src/stores/sdk-session-visits.ts`, wired from `initSessionSubscriptions`. `SdkSessionPane` registers only while the tab is live and the session-ui `connectionState` is `"ready"`. Focus comes from `window.taskflow.onWindowFocusChanged` (Electron), or from window focus/blur plus `visibilitychange` in browser dev mode. Dialogs block visits through `overlayRects()`.
- Deviation from the plan: a rejected visit keeps its `sent` key (the plan says it is removed). It is retried only at the next `onBackendReady`, which is what the plan's own test asks for ("not on ordinary store changes").
- `sent` keys for a session are dropped whenever its outcome in the store clears or changes, so a stale list that brings an outcome back is visited again.
- `getTaskStatus` and the sidebar project dot now use `aggregateDisplayStatus`, so attention outranks working (before, `getTaskStatus` put working first). `getTaskStatus` has no UI caller.
- Known, not fixed (Sol P2, pre-existing): session-to-backend ownership (`noteSessionBackend`) is not migrated on backend rekey, so a status or outcome noted under a provisional backend id can outlive the canonical backend's reset. `sessionStatus` already behaved this way before Section 2. Outcomes follow the same ownership.
- Known, not fixed (Sol P3): `onBackendReady` can resend a visit that is still in flight from the bootstrap list. It is harmless, because a visit is idempotent and the backend answers with a snapshot.
- Tests (each file on its own): `sdk-session-visits.test.ts` 11, `session-sync.sdk.test.ts` 11, `session-subscriptions.test.ts` 3, `SdkSessionPane.test.tsx` 17, `TabItem.test.tsx` 2, plus `session-sync.test.ts` 10 and `session-sync.backend.test.ts` 7 unchanged and passing. UI typecheck and scoped oxlint are clean.

## Section 3 facts (for Section 4)

- **Deviations from `03-mobile.md`:**
  - `useSessionVisit` takes one more argument, `chatReady`. SessionScreen computes it with `isChatCurrent` (`lib/session-visit.ts`): the first load has finished (no "Loading…"), the view is `chat`, the SDK store's `connectionState` is `ready`, and the session-ui `synced` flag is set, so the latest subscribe (including a reconnect's resync) has landed. The last two conditions came from the Sol review.
  - `readyEpoch` is `ConnectionController.getReadyEpoch()`, read in `ConnectionProvider` with `useSyncExternalStore`. It is 0 from the start of a gate run, on teardown and on dispose, and otherwise a counter that grows with every gate opening.
  - `sessionRowLabel` keeps the kind labels for `attention` as well (CLI's `cliActivityLabel` delegates there and must not change). `input` with no kind reads "needs input".
  - Check 5 used a **question** instead of an approval. The sandbox keeps the real `HOME`, and the owner's `~/.claude/settings.json` (`defaultMode: acceptEdits` plus allow rules) let both `touch` and `rm` run without asking. Questions take the same input path (pending > 0 → `input`).
- **Sol review (gpt-6.2-sol, Mode B over `6c8081d4..62feb92b`): 3 P2, 1 P3.** Fixed in `9978e47b`: a visit could be sent while a reconnect was still resyncing a cached chat (P2), and while the screen still showed "Loading…" during the first load (P2). Not fixed:
  - P2, the Composer's Permissions action sheet doesn't count as obscuring. It is a small native sheet and the chat stays visible around it; the plan's obscured list is the New Task and New Session sheets only.
  - P3, `readyEpoch` stays positive between a socket drop and the next gate run. A visit sent in that gap fails, keeps its key, and the next epoch retries it. No wrong state results.
- **Simulator run (2026-12-18, TF iPad 12.9, iOS 27, Debug dev client).** Sandbox backend on port 47861 (`TASKFLOW_CONFIG_DIR=<scratch>`), seeded with `dev-seed.ts`, one SDK Claude session (haiku) in the pinned task, driven by WS prompts. The backend's unseen outcomes were read with `SDK_PENDING_REQUESTS_LIST` from a desktop-scoped WS client, which doesn't visit.
  1. Turn finishes while another workspace is selected: amber dot; the accessibility label reads "claude, your turn". Pass.
  2. Selecting that workspace (the session becomes the active tab): the dot cleared within 1.5 s. Pass.
  3. Turn finishes while a shell tab of that workspace is active: the dot stays; switching to the claude tab clears it. Pass.
  4. New Task sheet open over the active session: the outcome stays unseen on the backend; it clears right after Cancel. Pass.
  5. Question request: steady blue (`info`) dot with a pending badge; the label reads "has a question"; viewing doesn't clear it; answering does, and the turn that then finishes on screen leaves no status (Review Focus 1). Pass.
  6. Backgrounded app (Home), turn finishes: the outcome stays unseen; foregrounding on that session clears it. Pass.
  Screenshots are in the Section 3 session scratchpad (`shots/01…06`). They are not committed.
- **Simulator gotchas (new):**
  - After an `agent-device open <url>` (a deep link or the `expo-development-client` URL), the runner re-activates the app on the next command (`ACTIVATE reason=stale_target`). The Expo dev client then drops to its launcher in the same process. Workaround: open the app by bundle id only, load Metro from the launcher's "Enter URL manually" (`http://127.0.0.1:8081`), and pair by typing the address and code. Avoid URL opens afterwards.
  - A Release build of the development variant refuses loopback addresses (`allowLoopbackHttp: __DEV__`), so it can't pair with a local sandbox.
  - `packages/mobile/ios` (gitignored) was left as a development prebuild (`com.bearingkind.taskflow.dev`); the release scripts prebuild again. The app was uninstalled, the simulator shut down, Metro and the sandbox stopped, and DerivedData (5.7 GB, scratchpad) deleted.

