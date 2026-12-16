# Section 2 review triage

Base `75001315`. Reviewer: `gpt-6.2-sol`.

## Round 1 (`s2-review-1.md`)

| # | Finding | Verdict | Fix |
|---|---|---|---|
| 1 | P2 `isSessionActive` renews the pairing, and the broadcaster calls it per event, so passive desktop traffic extends an unused pairing | Confirmed (`ws/server.ts` broadcast filter and the message path share `isMobileSessionDispatchAllowed`). Also matches the automated security note. | `isSessionActive` is read-only. New `MobileAuthService.touchSession(id)` renews; only the mobile WS request guard (`index.ts`, `createMobileWsGuard`) calls it. Tests: unit (`isSessionActive` at 91 d is false after a verify at t0; `touchSession` keeps a busy socket alive). |
| 2 | P2 a `createId` replay after the task was archived or deleted returns the stale snapshot | Confirmed | Replay re-reads the task and throws "The task from this request is no longer active" when it's gone. Test in `tests/handlers/task.test.ts`. |
| 3 | P2 moving a waiting CLI session out of master leaves mobile with no status | Confirmed | `moveSession` sends the tracker's current status after broadcasting the destination (`broadcastCurrentCliStatus`, shared with the publication catch-up). E2E test in `auth.mobile.test.ts`. |

Not raised, left as an owner question: an absolute lifetime cap from `createdAt` for the sliding token.

## Round 2 (`s2-review-2.md`)

| # | Finding | Verdict | Fix |
|---|---|---|---|
| 1 | P2 a `createId` replay returns sessions another backend instance added | Confirmed (test went red with the filter removed) | Replay returns `filterTaskSessions(current, config.instanceId)`. |
| 2 | P2 the address in the pairing dialog is truncated, so a long host or port can't be typed | Confirmed (`truncate` on the `dd`) | The address wraps (`break-all`). |
