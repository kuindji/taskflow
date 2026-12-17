# Section 4 review triage

Base `a1bd709c`. Each finding was checked against the code before fixing.

## Round 1

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A slow logout in `remove()` resets the stores after the owner switched to another machine | **Confirmed** (reset ran after the await) | `logout()` is called first (it disconnects at once), then `close()` and `resetStores()`, and only then the await. Test: deferred logout + `switchTo` |
| 2 | P2 | A new pairing link while Pair is showing keeps the old form | **Confirmed** (stack router updates params, state is mount-only) | `PairScreen` is keyed on the link's params |
| 3 | P2 | A startup revocation's navigator reset drops an unconfirmed pairing link | **Confirmed** | `navigation/pending-pair-link.ts` holds it until Pair succeeds or Back; `onReady` reopens it after a reset |
| 4 | P2 | A failed Keychain write still reports pairing success | **Confirmed** | `persist()` resolves false on a failed write; `pair()` waits for it, rolls the list back, and returns "Paired, but this device couldn't save it…". Test added |
| 5 | P3 | A reimported theme reusing a deleted import's id keeps the stale colours | **Confirmed** (backend can reuse ids) | `themeSelectionNeedsFetch`: a newly selected imported id refetches `THEMES_LIST`. Tests added |

## Round 2

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The old token's revocation during a re-pair's save nulls the new token | **Confirmed** (`markRevoked` by id while `pair()` awaits the save) | `onUnauthorized` marks the entry revoked only if it still holds the rejected token. Test added |
| 2 | P2 | A machine being removed stays selectable while logout is pending | **Confirmed** | `remove()` drops the entry and picks the next machine before awaiting the sign-out. Test added |
| 3 | P2 | A rejected QR left in view is resubmitted until the rate limit trips | **Confirmed** (scanning resumed after a failed exchange) | Scanning pauses after a failed or unreadable scan; "Scan again" resumes |
| 4 | P3 | Swipe-back leaves a dismissed pairing link pending | **Confirmed** (native pop skips `onBack`) | `PairRoute` clears it on `beforeRemove`, which a navigator reset (unmount) doesn't fire |

## Round 3

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A failed Keychain write on remove is silent, and the entry returns on relaunch | **Confirmed** | `remove()` resolves false and puts the entry back; Machines shows "Couldn't remove …". Test added |
| 2 | P2 | A reset mid-pairing reopens the confirmation for a code that then pairs | **Confirmed** (rare: revocation found while a confirmed re-pair is in flight) | `pendingPairLink.markPaired`; `PairRoute` pops when its link has paired |
| 3 | P2 | The Home scanner stays live under a pushed confirmation | **Confirmed** | `CameraView` renders only while the screen is focused (`useIsFocused`) |
| 4 | P2 | "Try again" shows connected before the Mac answers | **Confirmed** (my reading of "restart the timer" set `connected`) | `unreachable` gains `retrying`; the notice shows "Trying…" until the handshake passes or 8 s pass. Tests updated |

## Round 4

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A failed Keychain read is cached as an empty list; the next pairing overwrites every saved machine | **Confirmed** | `loadSavedMachines` throws on a failed read; `ensureLoaded` reports it and retries on the next action; `pair()` reads before exchanging (the code isn't spent) and fails with "couldn't read its saved machines". Test added |
| 2 | P2 | A failed save on removing the only machine leaves the pair screen with the entry restored; two writes can disagree | **Confirmed** | `remove()` commits the deletion and the fallback in one write before tearing anything down; on failure nothing changes. Test added |
| 3 | P2 | A reopened socket publishes `connected` before its handshake | **Confirmed** (status handler path) | Only `runGate` moves to `connected`. Test added |
| 4 | P2 | An AsyncStorage failure rolls back a pairing whose token is already in the Keychain | **Confirmed** | The Keychain write is the commit; `lastUsedId` is best effort and logged |

## Round 5

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Re-pairing a Mac with a live token leaves the old device session authorized | **Confirmed** (one backend session per exchange) | After the new token is saved, the replaced token is signed out (best effort). Test added |
| 2 | P2 | Overlapping removals leave Home on a deleted machine with no client | **Confirmed** (intent check skipped the fallback) | After a committed removal, Home is reconciled: if nothing is live and the shown machine is gone, connect to `lastUsedId` or the first machine, else `no-machines`. Test added |
| 3 | P2 | A socket dropping during the first load still publishes `connected` | **Confirmed** | The first load publishes `connected` only if the client is still connected; otherwise the next open reloads. Test added |

## Round 6

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Overlapping removals: a later write commits an earlier removal whose own write failed | **Confirmed** (needs a failing Keychain during two removals) | A failed removal puts back only its machine and writes the list again, so memory and the next write agree. Test added |
| 2 | P2 | A first load that ends during a long-wake probe never publishes `connected` (R5 fix regression) | **Confirmed** | The finished run waits for `connected`; a microtask later it completes unless a reopen started a new gate run. Test added |
| 3 | P2 | Removing an unreachable Mac reports success although the token wasn't revoked | **Confirmed** | `MobileClient.logout()` now resolves whether the machine confirmed (2xx or 401); `remove()` returns `removed` / `removed-not-signed-out` / `save-failed`, and Machines tells the owner to remove the device in Mobile Access. Tests in mobile-core and the controller |
| 4 | P3 | A cancelled pairing, or one whose save failed, leaves its new session on the machine | **Confirmed** | The returned token is signed out (best effort). Test added |

## Round 7

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A failed pairing write after a queued switch write leaves the revoked token in the Keychain | **Confirmed** (same pattern as R6 #1) | The rollback writes the list again. Test added |
| 2 | P2 | A wake probe that answers after the notice showed leaves "Can't reach" on a working socket | **Confirmed** | On `connected` without a reopen (checked a microtask later, after any `onReconnect`), a passed and loaded connection returns to `connected`; a new socket still goes through the gate. Test added |
| 3 | P3 | The camera prompt can appear under a link confirmation, or on a cold start before the list loads | **Confirmed**, and the cold start also flashed the pair screen | New `starting` state (blank screen) until the list is read; the permission request waits for focus. Test added |

## Round 8 (ceiling; fixed, not re-reviewed)

No P0/P1 remained, so the loop stops here.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Removing a Mac whose re-pair is still saving signs out only the live client's old token | **Confirmed** | `remove()` also signs out the saved token when it differs from the live client's, and reports `removed` only if both are confirmed. Test added |
| 2 | P2 | A handshake that fails on a socket that stays open leaves Home on "Connecting…" with no Try again | **Confirmed** | The unreachable timer runs until the protocol check on the current socket passes, so this ends in `unreachable` and "Try again" redials. Test added |
| 3 | P3 | A failed removal of the current Mac leaves `lastUsedId` on the fallback | **Confirmed** | The rollback restores the previous `lastUsedId` unless a newer switch changed it. Test added |
