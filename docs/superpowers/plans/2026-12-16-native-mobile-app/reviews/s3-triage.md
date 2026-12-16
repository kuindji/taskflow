# Section 3 review triage

Base `c58b7c1c`. Reviewer: `gpt-6.2-sol` (`codex exec review`).

## Round 1 (`s3-review-1.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A Release prebuild after a development one keeps `NSAllowsLocalNetworking: true` (prebuild merges into the existing Info.plist) | **Confirmed**: `ios/Taskflow/Info.plist` read `true` after the Release probe prebuild | `app.config.ts` sets `NSAllowsArbitraryLoads: false` and `NSAllowsLocalNetworking: isDevelopment` on every variant; re-prebuilt without `APP_VARIANT` gives `false`. `install-device.ts` defaults `APP_VARIANT` to `development` for Debug and `production` for Release. |
| 2 | P2 | `LoopbackPairCheck` waits forever when the socket never opens, leaving a client reconnecting | **Confirmed**: `waitForConnected` only settles on `connected`/`unauthorized` | 15 s deadline that unsubscribes and rejects, so `finally` closes the client |
| 3 | P3 | `parseCssColor` rejects percentage RGB channels (`rgb(100% 0% 0%)`) | **Confirmed** | Channels may end in `%` and scale to 0–255; tests for comma and space syntax |
