# Section 7 review triage

Base `733df759`. Reviews: `s7-review-<k>.md`.

## Round 1

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The banner renders under native `pageSheet` modals (New Task, New Session): haptic but no tappable banner | **Confirmed** (both sheets are RN `Modal`s presented above the root view) | Banner renders in `FullWindowOverlay` (react-native-screens, its own window); every tap posts a `workspaceTarget`, and `HomeSplit` closes both sheets first (`reveal: false` when the iPhone opens the session screen itself) |
| 2 | P2 | Vendored native markdown code (md4c in `cpp/enrmrkd`, remend port in `cpp/repair`) lacks its notices | **Confirmed** (headers name Martin Mitáš; `LICENSE.remend` is Apache-2.0, Vercel) | `gen-licenses.ts` adds both entries from the installed package; `THIRD_PARTY_LICENSES.md` lists them |
| 3 | P2 | A CLI terminal redraw (`source: "activity"`, `working`) after the hook's `attention` cancels the waiting alert, and the settle check reads the store's activity status | **Confirmed** (onStatus cancelled on any non-attention status) | Activity statuses are ignored by the detector; the settle check uses the hook status for CLI sessions. Tests: redraw keeps the alert, hook `working` still cancels it |
| 4 | P3 | Exit alert for a project session whose workspace left the sidebar: the tap pops the stack and then does nothing | **Confirmed** | `findWorkspace` moved to `sidebar-model`; the tap checks the destination first and says "That workspace is no longer in the sidebar" |
| 5 | P3 | An interrupted swipe-out animation's completion clears the replacement banner | **Confirmed** (`start` callback ran on `finished: false`) | Dismiss only when `finished`, and only the alert id that was showing |

## Round 2

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | An alert tap closes New Task mid-launch; the sheet's effect cleanup cancels the `TaskLaunchFlow`, so the agent never starts | **Confirmed** | `NewTaskSheet` takes `keepRunningOnClose` (set by `HomeSplit` for an alert-driven close, cleared on the next open). On that close a flow in a self-finishing phase (creating, waiting-worktree, launching-session, disabling-worktree) keeps running detached and doesn't navigate; phases that wait for the owner are still cancelled |
| 2 | P2 | glog's (and other RN native libraries') binary-redistribution notices are missing | **Confirmed** (`ReactNativeDependencies.framework` bundles glog, double-conversion, SocketRocket, folly, fmt, boost, fast_float; Hermes is linked too) | New `THIRD_PARTY_LICENSES.md` section "React Native's native libraries" with each notice (headers from the framework, Hermes's pod LICENSE, SocketRocket's upstream LICENSE); `gen-licenses.ts` reads them into the licenses screen |
| 3 | P2 | A CLI session already working when the app connects never alerts: `hookStatusBySession` is empty | **Confirmed** (no hook state is sent on connect) | With no hook status yet, the CLI "after working" test falls back to the store's status from the snapshot. Test added |
| 4 | P3 | On two panes a session moved to another workspace before the tap opens the old workspace | **Confirmed** | The tap resolves the session's current workspace (`workspaceOfSession`) for session alerts; exits keep theirs |

Also from the simulator run: the licenses row's accessibility label included the chevron; it is now "Open source licenses".

## Round 3

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | CLI hook state isn't synced on connect/reconnect: a cached pre-drop hook status outranks the fresh snapshot, and a 3 s-quiet turn at connect already reads `attention` | **Partly confirmed.** The reconnect case is fixed: `AlertDetector.resynced()` (called from the transport's `onReconnect` through `EventTap.reconnected`) drops cached hook statuses, so the snapshot decides. Test added. The connect-while-quiet case needs the backend to report hook status separately from the tracker's activity status (a protocol change); **deferred** to the handoff's follow-ups | |
| 2 | P2 | An alert closing New Task during `TASK_CREATE` leaves a detached `create-failed` flow nobody can retry; a resubmit gets a new `createId` and can duplicate | **Confirmed** | "creating" is no longer detached. While the create request is in flight (`onCreatingChange`), an alert tap leaves New Task open, so a failure keeps its retry with the original `createId` |
| 3 | P2 | fast_float and ZXingObjC (expo-camera) notices missing | **Confirmed** | Both added to `THIRD_PARTY_LICENSES.md` ("Native libraries in the iOS app") and the generator |
| 4 | P3 | A New Session launch closed by an alert and the sheet reopened: the old reply closes the new sheet or selects the old session | **Confirmed** | `NewSessionSheet` counts opens and closes; a reply from an earlier sheet only starts the session, it doesn't touch the current sheet |
| 5 | P3 | A session moved into a subtask before the tap falls back to the old workspace | **Confirmed** | Session alerts need a current visible owner, or the tap says "That session is no longer in the sidebar" (both layouts) |

## Round 4

Findings 1–3 all come from letting an alert tap close a sheet that holds a submission (rounds 1–3 kept patching that). The design changes instead: **a New Task or New Session sheet with a submission in progress, or a failed one waiting for its retry, owns the screen. A banner tap then only dismisses the banner.** Sheets report this through `workspaceTarget.setSheetBusy`; `AlertProvider` checks `isSheetBusy()` first. This matches Section 6's rule that a launch in flight owns its sheet. The round 2–3 machinery (`keepRunningOnClose`, detached flows, `onCreatingChange`, New Session's sheet generation) is removed. Idle sheets still close on a tap.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A tap during `TASK_CREATE` leaves New Task in front, and its completion opens the new session instead of the tapped one | **Confirmed** | Busy sheets keep the screen; the tap doesn't navigate |
| 2 | P2 | An alert closing New Task in `create-failed`/`launching-session` loses the `createId`/`launchId` | **Confirmed** | Every non-idle New Task phase is busy |
| 3 | P2 | An alert closing New Session mid-launch drops the launch id | **Confirmed** | `creating` or a shown error is busy |
| 4 | P2 | Connect during a quiet CLI turn: the snapshot's `attention` is activity-derived, so the completion hook doesn't alert | **Confirmed, deferred** (same as round 3 #1): needs the backend to report hook status apart from the tracker's activity status. Listed in the handoff's follow-ups | |

## Round 5

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Connected mid-turn (`working` snapshot), then a quiet spell (activity `attention`) before the completion hook: no alert | **Confirmed** | Until a CLI session's hooks are heard, the detector takes the store's snapshot status as the hook baseline on the first status event, before an activity status can overwrite it. Test added; the reconnect test now models the reload |
| 2 | P2 | The remend entry shows only the attribution header, not the Apache-2.0 terms | **Confirmed** | New "remend" section in `THIRD_PARTY_LICENSES.md` with the notice and the license; the generator reads it |
| 3 | P3 | `FullWindowOverlay` is modal for VoiceOver by default, hiding the screen under the banner | **Confirmed** | `unstable_accessibilityContainerViewIsModal={false}` |

Rounds 3 and 4's "connect during a quiet turn" case is covered by #1 when the snapshot said `working`; only a connect after the quiet spell already set the snapshot to `attention` still needs a backend hook status (follow-up).

## Round 6

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A CLI completion hook that arrives on the new socket before the `SYSTEM_INFO` handshake is wiped by `resynced()`, which ran from the gated transport's `onReconnect` (post-handshake) | **Confirmed** (`connection-controller.ts` fires transport reconnect handlers after `runGate`'s handshake, while events pass through on `isCurrent` alone) | `app-connection` calls the tap's `reconnected()` from the raw client's `onReconnect`, which fires in `ws.onopen`, before any of the new socket's events. The archive reload stays on the gated transport |
| 2 | P2 | A request that opens for a session the store doesn't list yet (it started while offline; the reload is in flight) is dropped for good | **Confirmed** | The detector holds such requests for `OWNER_WAIT_MS` (10 s). `AlertProvider` calls `ownersChanged()` when the store's tasks or projects change; once the session's workspace is visible, the alert fires if the app is in front and the store still has a pending request. The hold is dropped on a closing count, an exit, a subtask owner or backgrounding. 8 tests |
| 3 | P3 | The licenses screen is unreachable before the first pairing | **Confirmed** | The unpaired root `PairScreen` gets an "Open source licenses" link (optional `onLicenses`) |

## Round 7

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | After a reconnect, terminal output before the reload seeds the stale `attention` as the CLI baseline, so the completion hook doesn't alert | **Confirmed** | The seeded hook baseline is gone. Until a hook is heard, the detector notes whenever the store said `working` at an event (snapshot or reload), and a first hook `attention` alerts if it did. Hooks heard since the last resync still decide on their own |
| 2 | P2 | A stale positive pending count (cleared by the reload during the settle) blocks a real waiting alert | **Confirmed** | The pending check runs only at the settle check, against the store as it is then |
| 3 | P3 | A held request can be announced after it was resolved while another request of the session stays open | **Confirmed** | The count events don't say which request closed. A held entry tracks the count; once it drops, the alert names no request and shows the oldest open kind (`kind`), so a tap opens the session without focusing a stale card |
| 4 | P3 | A held alert is released when the task loads before its project, while the sidebar can't show it yet | **Confirmed** | The owner index lists a task only when its project is loaded, as `buildSidebar` does; the store subscription re-checks when the project arrives. Test setup now includes project `p1` |

## Round 8 (ceiling: these fixes are covered by the final review, not a round 9)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The Hermes binary includes vendored LLVM (`external/llvh`) and David Gay's `dtoa.c`, whose notices are missing | **Confirmed** (both directories are in Hermes's source tree with their own terms) | `THIRD_PARTY_LICENSES.md` gains "LLVM (llvh, in Hermes)" (Apache-2.0 with LLVM Exceptions plus the legacy NCSA text, from `external/llvh/LICENSE.txt`) and "dtoa (in Hermes)" (the `dtoa.c` header). The generator lists both; 739 entries |
| 2 | P3 | A held request survives a reconnect and can be announced after the desktop resolved it offline (`TASK_LIST` lands before the pending list) | **Confirmed** | `resynced()` drops held requests. Test added |
