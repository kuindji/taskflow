# Section 1 review triage

Base `8569cecd`. Reviewer: `gpt-6.2-sol` (`codex exec review`).

## Round 1 (`s1-review-1.md`)

| # | Finding | Verdict | Evidence / fix |
|---|---|---|---|
| 1 | [P2] A heartbeat in flight when the app backgrounds keeps its 10 s deadline; after a long wake the probe succeeds, then the old deadline retires the healthy socket. | Confirmed | Test `a heartbeat deadline armed before background does not retire a socket the wake probe proved alive` failed (socket closed with 4000). Fix: `stopHeartbeat()` bumps `heartbeatGeneration`; a heartbeat's deadline and result are ignored once its generation is stale. |
| 2 | [P2] `network-changed` between a policy attempt's open and the policy consuming its success: `redialNow()` queues a wake, then the policy clears `needed` and `wake` on the old success; client stuck in `reconnecting` with no socket or timer. | Confirmed | Test `network-changed right after a policy attempt opens still dials again` failed (2 sockets, no third). Fix: the policy's `attempt` wrapper reports failure when the attempt succeeded but the socket is already gone on a live epoch, so the queued wake redials. |
