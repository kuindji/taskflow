# Plan review round 2: triage

Round 1 items Sol marked resolved: B01, M01, M02, M03, M05, M10, M12, M14, M15, m01, m02, m03.

| ID | Verdict | Evidence checked | Fix |
|---|---|---|---|
| B02 | Confirmed | `pair()` had no intent guard, and saves weren't ordered. With `mobile:<machine>`, A → B → A reuses a key. | §4: the backend id includes the generation; `pair()` has an intent generation; machine-list writes are queued. Tests added. |
| B03 | Not adopted | `t3-highlights` takes its colours from its own generated light and dark tables (`apps/mobile/src/lib/highlights.ts`, `HIGHLIGHTS_THEME_STYLES`). It can't follow Taskflow themes, which the owner required. The spec makes the renderer the builder's call. | Index records the deviation for the owner to confirm. The spike still tries the fork first. |
| M04 | Not adopted | Section 1 ports no UI. The spec asks for the spike "before porting UI", and `main` keeps the PWA until merge. | Index records the reasoning. |
| M06 | Confirmed | `color-utils.ts` parses hex only, and imported overrides can be any string. | §3 T3–4 (below): normalise, per-token fallback, an `rgb()` override fixture. |
| M07 | Confirmed | Checking the final URL happens after a 307 has already forwarded the body. | §1 T3: `redirect: "manual"`, 3xx and opaque redirects fail. §4: `expo/fetch`, plus a simulator check that the redirect target gets no request. |
| M08 | Confirmed | `MobileClient` calls `onReconnect` on socket open. The SDK store and the launch flow resend from it. | §4: a gated transport that holds `sendRequest` and `onReconnect` until the reconnect handshake passes. Tests added. |
| M09 | Confirmed | The spec puts the last-used id in plain preferences. | §4: `preferences.ts` (AsyncStorage). Tests for a missing last-used id. |
| M11 | Confirmed | The store keeps one runtime per key, and the effect wasn't keyed on transport. | §6: `HoldRegistry` reference counts, the effect keyed on transport, the Session route keyed by session id. |
| M13 | Confirmed | Stopping the backend destroys the pending request, so that check proves nothing. | §6: pure `request-submit.ts` with tests; the device step was removed. |
| M16 | Confirmed | `AppState.currentState` at fire time can't see a round trip. | §7: `backgrounded()` cancels timers; the provider calls it. Test added. |
| M17 | Confirmed | The default port file is PID-scoped in tmpdir (`config.ts` ~line 213). Teardown came before the owner's camera checks. | §3: `TASKFLOW_PORT_FILE` and `--port-file`. §7: pair both devices, preflight over the real socket, sandboxes kept until the owner's camera checks. |
| R2-01 | Confirmed | `dist:win:all` starts with `bun run build:mobile &&`, and the `/mobile/` grep would match `/api/mobile/`. | §1 T6. |
| R2-02 | Confirmed | `loadInitialData` swallows errors into `loadError`. | §5: error strip, a full reload on retry, a store test. |
| R2-03 | Confirmed | t3code tracks `backgroundedAtMs` across `inactive`. | §4: t3code's `wakeupOnActive` shape plus a lifecycle tracker test. |
| R2-04 | Confirmed | `handlers/session.ts` ~line 133 fingerprints the launch. The PWA reuses the id only for the same request. | §6: `launch-retry.ts`. |
| R2-05 | Confirmed | `markdownTruncated` exists; the desktop has "Load full plan". | §6: local "Show all", a full-plan load, Approve disabled until loaded. |
| R2-06 | Confirmed | The spec says alerts for events anywhere on the Mac. | §7: no on-screen suppression; the tap scrolls to the card. |
| R2-07 | Confirmed, minor | `ws/server.ts` doesn't enable `perMessageDeflate`. | §3 note and an index decision: compression is a follow-up. |
| R2-08 | Confirmed | `app.config.ts` didn't set `icon`. | §3 T1. |
