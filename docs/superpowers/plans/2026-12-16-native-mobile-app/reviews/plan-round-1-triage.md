# Plan review round 1: triage

Reviewer: `gpt-6.2-sol`. Each finding was checked against the code by Claude.

| ID | Verdict | Evidence checked | Fix folded into |
|---|---|---|---|
| B01 | Confirmed | `teardownSocketOnly` (mobile-client.ts:441) nulls the handlers without settling the attempt promise. `reconnect-policy.ts` `retryNow()` only sets `wake` while `running`, so a stalled handshake blocks every later attempt. | §1 T2: handshake deadline, retirement settles the attempt, wakeups replace a stalled socket. §4 T2: the unreachable timer also covers the first connect. |
| B02 | Confirmed | `onConnected` awaits several RPCs and nothing guards them after a switch. `MOBILE_BACKEND_ID` is one constant for every machine. | §1 T2: machine-scoped backend id. §4 T2/T3: connection generation, guard after each await. Switching resets routes, sheets, selection and alerts. |
| B03 | Confirmed | The probe is `__DEV__`-only but measured in Release, and Release has no Perf Monitor. The spec prefers the t3code fork first. | §3 T5: a profiling variant (`EXPO_PUBLIC_PROBE=1`) in a Release build, an on-screen frame counter, the fork first, proof of the fenced-code hook. The index explains why highlighting doesn't use t3-highlights. |
| M01 | Confirmed | `formatTailscaleAuthorityInfo` builds `url = origin + "/mobile/"`. Settings shows and copies `status.url`. The tailscale-serve test expects it. The readiness probe uses `/`, which is unaffected. | §1 T6: drop `url` from `TailscaleAuthority`/`MobileAccessStatus`, Settings shows `origin`, update the test. |
| M02 | Confirmed | `isSessionActive` checks expiry on every WS request but never renews. | §2 T1: renew in `isSessionActive` too, on the same throttle. Test a busy socket past its original expiry. |
| M03 | Confirmed | PTY `cleanup` deletes the session before `onExit`. `markSessionActivity` and the attention timeout change tray state without broadcasting. | §2 T3: capture exit eligibility (as `exitingMobileEligibleSessionIds` does for SDK), a tracker `onStatusChange` hook, mobile-only status broadcasts (`audience: "mobile"`). Tests use real output, timeout and exit. |
| M04 | Partly | Section 1 isn't UI, so removing the PWA before the spike matches the spec ("spike before porting UI"), and the branch keeps it recoverable. But §3's dev pairing does assume §2. | Index: §3 depends on 1 and 2. Downgraded to minor. |
| M05 | Confirmed | The Metro resolver pins `zustand` to the app's `node_modules`, but the dependency list doesn't include it. | §3 T1: add `zustand`. |
| M06 | Confirmed | `deriveTheme` sets `--card` to `ansi.black`, so a light imported theme gets a black card under dark text. | §3 T4: test per-surface foregrounds, pull a far-off card back near the background, add an opposite-lightness fixture. |
| M07 | Confirmed | Manual Address/Code fields can't go through `parsePairingLink`. Nothing limits where the code is sent. | §1 T3: `parseMachineAddress` (https and `*.ts.net` only, loopback http in dev only, no userinfo/path/query/fragment), used by link and manual entry alike. Exchange rejects redirects. |
| M08 | Confirmed | PWA `App.tsx` subscribes before `connect()` and reloads on reconnect. The plan loaded first and subscribed after. | §4 T3: port the PWA wiring order. `SYSTEM_INFO` first, then load. Test an immediate git event and an incompatible backend. |
| M09 | Confirmed | `SavedMachine.token: string` can't express a revoked machine. | §4: `token: string \| null`. Init and switch handle revoked records without dialing. Stores clear on revoke. |
| M10 | Confirmed | `getFailedWorktreeRecovery` also covers a disabled root with a failed (possibly archived) subtask. Archived tasks aren't part of the initial load. | §5: recovery from `getFailedWorktreeRecovery(task, tasks, archivedTasks)`. Load archived when a workspace opens and when Archived opens. Filter subtasks in both views. |
| M11 | Confirmed | `loadTranscript` vs `subscribe` takeover. Desktop keys the effect on read-only state. | §6: subscription keyed on (backend id, session id, live/transcript). Test resume, including resume started on the desktop. |
| M12 | Confirmed | Desktop keys interrupt/force on `turnKey` (`activeTurnId ?? "running"`). | §6: `composerMode` takes turn keys. |
| M13 | Confirmed | Desktop tracks submitting ids and clears them in `finally`. | §6: a submitting set cleared in `finally`, the error shown, re-enabled if the request is still open. |
| M14 | Confirmed | Desktop `buildSubmittedAnswer` plus the required/allowEmpty/free-text visibility rules differ from the plan. | §6: move the desktop's pure answer rules into `session-ui` core and reuse them. No mobile copy. |
| M15 | Confirmed | The oldest kind would mislabel a newer request. | §2 T3b: `openedKind` on request-opened broadcasts. §7 uses it. |
| M16 | Confirmed | Explicit close removes the SessionRef before `SESSION_EXITED` (session-lifecycle.ts ~3094). | §7: the detector keeps its own owner index. Delayed alerts revalidate against current state. An exit tap opens the workspace. |
| M17 | Confirmed | The owner's installed Mac app doesn't run this branch. | §7 T3: on-device checks against a branch backend sandbox (scratch config, real HOME) with Mobile Access on its own serve port, and a second sandbox for the switcher. Scanning (in-app and system Camera) is an owner step. |
| m01 | Confirmed | `"command"` isn't a kind; it's `"command_execution"`. | §1 T1, §6 T1. |
| m02 | Confirmed | `sortTasksByCreatedAtDesc` in `@taskflow/shared` is the backend order. The PWA store appends. | §5: the model sorts with it. |
| m03 | Confirmed | The dev renderer needs `VITE_BACKEND_TOKEN`. | §6 T2 Step 5, §7. |
