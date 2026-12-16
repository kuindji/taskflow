# Section 3 review triage

Base `c58b7c1c`. Reviewer: `gpt-6.2-sol` (`codex exec review`).

## Round 1 (`s3-review-1.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A Release prebuild after a development one keeps `NSAllowsLocalNetworking: true` (prebuild merges into the existing Info.plist) | **Confirmed**: `ios/Taskflow/Info.plist` read `true` after the Release probe prebuild | `app.config.ts` sets `NSAllowsArbitraryLoads: false` and `NSAllowsLocalNetworking: isDevelopment` on every variant; re-prebuilt without `APP_VARIANT` gives `false`. `install-device.ts` defaults `APP_VARIANT` to `development` for Debug and `production` for Release. |
| 2 | P2 | `LoopbackPairCheck` waits forever when the socket never opens, leaving a client reconnecting | **Confirmed**: `waitForConnected` only settles on `connected`/`unauthorized` | 15 s deadline that unsubscribes and rejects, so `finally` closes the client |
| 3 | P3 | `parseCssColor` rejects percentage RGB channels (`rgb(100% 0% 0%)`) | **Confirmed** | Channels may end in `%` and scale to 0–255; tests for comma and space syntax |

## Round 2 (`s3-review-2.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | `install-device.ts` env assignment fails `typescript/no-unsafe-assignment` | **Confirmed** (`oxlint packages/mobile`) | Typed `env: Record<string, string \| undefined>` and a narrowed default variant |
| 2 | P2 | `bun run ios:sim` doesn't set `APP_VARIANT`, and `expo run:ios` skips prebuild when `ios/` exists, so the simulator can keep the Release ATS policy | **Confirmed** | `ios:sim` runs `APP_VARIANT=development` prebuild, then `run:ios` |
| 3 | P2 | `dev-pair.ts` hangs when the socket closes before a reply | **Confirmed** (only a matching message settled a request) | Pending requests reject on close/error and after 15 s |
| 4 | P3 | Inline `renderers.code` callback changes identity per chunk, defeating the fork's block cache during the measurement | **Confirmed** | Hoisted to a module constant |

## Round 3 (`s3-review-3.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | `normalise()` drops alpha, so a translucent override (`--secondary: rgba(255,255,255,0.08)`) became opaque white | **Confirmed** (new test failed) | Readable tokens composite over the resolved background by their alpha; the background composites over the source background, then black |

## Round 4 (`s3-review-4.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A generic xcodebuild destination can't register a new device, so a first install could fail after a good build | **Confirmed** (the plan names a device destination; the generic one was my workaround for a locked phone) | Device destination plus `-allowProvisioningDeviceRegistration` by default; `--generic` keeps the locked-phone build path |
| 2 | P3 | `dev-pair.ts` has no deadline on the WebSocket handshake and leaves it outside `finally` | **Confirmed** | Handshake bounded at 15 s, rejects on close/error, and runs inside the `try` |
| 3 | P3 | Multiline `rgb()` arguments return null | **Confirmed** (new test failed) | `[\s\S]*` in the function regex |

## Round 5 (`s3-review-5.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The gate's pairing POST has no deadline (dev-only screen) | **Confirmed** | Abortable fetch with the same 15 s deadline |
| 2 | P3 | Translucent text tokens composite over the page background instead of their own surface | **Confirmed** (new test failed) | `token()` takes the surface; card/secondary/accent/primary/destructive foregrounds composite over theirs |
| 3 | P3 | Signed RGB channels (`rgb(34 53 -2)`) are rejected; CSS clamps them | **Confirmed** (new test failed) | Signed channels accepted, clamped to 0–255 |

## Round 6 (`s3-review-6.md`)

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Primary, accent and destructive labels skip contrast correction (1.13–1.26:1 on the grey fixture) | **Confirmed** (extended `expectLegible` failed 7 tests) | `ensureContrast` at 4.5:1 on each label's own fill; `expectLegible` checks all three pairs |
| 2 | P3 | Overlapping gate checks can overwrite a later result | **Confirmed** | One check at a time; the button is disabled while busy |
| 3 | P3 | `+.08` alpha and `.5%` channels rejected | **Confirmed** (new test failed) | One CSS number pattern for channels and alpha |

## Round 7 (`s3-review-7.md`): minor only, review stopped here

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P3 | The static `GateScreen` import stays in Release bundles | **Confirmed** | Lazy import behind `__DEV__`; a Release export holds neither "Toolchain gate" nor "Stream 10 s" |
| 2 | P3 | Exponent notation (`8e-2`) rejected in `rgb()` | **Confirmed** (new test failed) | Exponent allowed in the CSS number pattern |

Round limit reached under `chain.md` (only minor findings remain); these two fixes were not re-reviewed.
