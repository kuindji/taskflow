# Section 1 review triage

Base `8569cecd`. Reviewer: `gpt-6.2-sol` (`codex exec review`).

## Round 1 (`s1-review-1.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] A heartbeat in flight when the app backgrounds keeps its 10 s deadline; after a long wake the probe succeeds, then the old deadline retires the healthy socket. | Confirmed | Test `a heartbeat deadline armed before background does not retire a socket the wake probe proved alive` failed (socket closed with 4000). Fix: `stopHeartbeat()` bumps `heartbeatGeneration`; a heartbeat's deadline and result are ignored once its generation is stale. |
| 2 | [P2] `network-changed` between a policy attempt's open and the policy consuming its success: `redialNow()` queues a wake, then the policy clears `needed` and `wake` on the old success; client stuck in `reconnecting` with no socket or timer. | Confirmed | Test `network-changed right after a policy attempt opens still dials again` failed (2 sockets, no third). Fix: the policy's `attempt` wrapper reports failure when the attempt succeeded but the socket is already gone on a live epoch, so the queued wake redials. |

## Round 2 (`s1-review-2.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] The round-1 wrapper only closed part of the window: a `network-changed` queued a microtask after the wrapper's check is still swallowed when the policy consumes the old success. | Confirmed | Test `network-changed 1 microtask(s) after a policy attempt opens still dials again` failed. Fix replaces the wrapper: every redial (`network-changed`, `foreground-long`, `retry()`, a short wake during backoff) stops the policy and dials under a fresh one (`dialWithFreshPolicy`), so no in-flight attempt of the old policy can clear the redial. Tests for 1–3 microtask hops pass. |
| 2 | [P2] `retry()` does nothing while `connected`, so an open socket that stopped answering can't be replaced; Section 4 Task 2 expects `retry()` to replace the socket within the same client. | Confirmed | Test `retry() replaces an open socket that may be unresponsive` failed. Fix: `retry()` redials whenever the client isn't closed or unauthorized; the next open fires `onReconnect` once. |
| 3 | [P2] `foreground-probe` skips the pending wait but keeps the accumulated backoff, so a failed dial after a short wake waits 30 s. | Confirmed | Test `foreground-probe resets an accumulated backoff` failed (30 s). Fixed by the same fresh policy: the next wait after the immediate dial is 2 s. |

## Round 3 (`s1-review-3.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] During the long-wake probe the client delivers events but rejects requests, so a launch flow woken by `TASK_UPDATED` fails with "Not connected" although the socket is fine. | Confirmed | Test `requests still go out on the open socket while the long-wake probe is pending` failed. Fix: `sendRequest` also accepts the socket under the wake probe; if the probe retires it, the request rejects with "connection lost" like any other loss. |
| 2 | [P2] `foreground-probe` during a reconnect handshake keeps the accumulated backoff (30 s after that handshake fails). | Confirmed | Test `foreground-probe during a reconnect handshake also resets the backoff` failed. Fix: a short wake while `reconnecting` always redials under a fresh policy, replacing a handshake in flight. |
| 3 | [P3] `parseMachineAddress` keeps the port's spelling: `:00443` and no port give different origins. | Confirmed | Test `canonicalises the port number and drops the default` failed. Fix: serialise the parsed number, so `:00443` → no port and `:08443` → `:8443`. |

## Round 4 (`s1-review-4.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] `foreground-probe` on an open socket keeps the retry counter from earlier failures (the policy only resets after 60 s stable), so a later drop waits 30 s. | Confirmed | Test `foreground-probe on an open socket resets the backoff from earlier failures` failed. Fix: `resetBackoff()` swaps in a fresh policy (marked connected) without touching the socket. |
| 2 | [P2] Backgrounding during an unanswered wake probe leaves its 3 s deadline armed; the next long wake sends no probe and the old deadline closes the socket. | Confirmed | Test `backgrounding during the wake probe drops it; the next wake probes afresh with its own 3 s` failed. Fix: the probe is an object `{ ws, cancelTimeout }`; `background`, `retireSocket` and `onclose` call `stopWakeProbe()`, and a stale probe's deadline or reply is ignored. A short wake after a dropped probe probes again instead of redialling. |

## Round 5 (`s1-review-5.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] After a background drops the wake probe, `sendRequest` rejects on the still-open socket that keeps delivering events, so a launch flow woken by `TASK_UPDATED` fails. | Confirmed | Test `requests still go out on the open socket after a background dropped the wake probe` failed. Fix: requests are usable on an open socket while `connected` or `reconnecting`; with no open socket they are refused as before. |
| 2 | [P3] A short wake that re-probes the socket keeps the stale backoff. | Confirmed | Test `a short wake that re-probes a socket also resets the backoff` failed. Fix: `resetBackoff()` before the re-probe. |

## Round 6 (`s1-review-6.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] A short wake during a stalled **first** handshake (`connecting`) does nothing; the next dial waits for the 10 s deadline. | Confirmed | Test `a short wake during a stalled first handshake dials again at once` failed. Fix: `foreground-probe` treats `connecting` like `reconnecting`. |
| 2 | [P2] A first-ever connection that succeeds after `retry()` doesn't fire `onReconnect`. | Rejected (by design) | The plan says `retry()` keeps `hasConnectedBefore`, so `onReconnect` means "opened again after an earlier open". Section 4's controller runs `handshake` and `loadData` on every (re)open it observes and fires its own gated `onReconnect` once the handshake passes (04-connection.md, gated transport), so the first open after a retry is loaded there. Firing the raw `onReconnect` on a first open would load twice. Section 4 should keep driving the first load from the open, not from `onReconnect`. |

## Round 7 (`s1-review-7.md`)

Clean: "No material defects found". Stopped here.
