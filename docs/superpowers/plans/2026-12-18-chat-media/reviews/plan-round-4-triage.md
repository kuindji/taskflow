# Plan review round 4 (gpt-6.2-sol), 2026-12-18

1 blocker, 8 majors. All accepted. Spot-checked by Claude: 1 (the SDK read path re-checks pairing **and current owner** after its await, `sdk-session-manager.ts:2036`), 5 (`session-lifecycle.ts:1532` calls `driver.start` directly), 7 (`WebSocketProvider.connectDevRenderer` is a separate boot path).

| # | Finding | Fix |
|---|---|---|
| 1 B | Moved-to-master session passes the final mobile check | final synchronous check includes current owner and closing state (00-design, s2 test) |
| 2 M | Close vs queued upload publication deadlock | release the writer lease before queueing publication; re-check and commit/discard under the fence (00-design, s4) |
| 3 M | Promotion not recoverable; `.claimed` invalid | stable `att-<uuid>` id, manifest then rename, every step re-entrant; no mapping file (s4) |
| 4 M | Ledger lost on restart | `MediaStore.init` rebuilds usage at startup before serving (00-design, s2) |
| 5 M | Sink wired at the wrong hook | session-lifecycle launch and resume contexts; normal-path test (s3) |
| 6 M | Codex image after settlement lost | bounded per-turn state kept past settlement (s3) |
| 7 M | Vite boot path, upload flag, reattach port | both boot paths publish `{origin, readSupported, attachmentsSupported}`; drafts rebuild on origin change (s5, s7) |
| 8 M | iOS tap paths lose media kind | `kind: "image"` on native taps; image-only pager; video/audio routed to players (s8, s9) |
| 9 M | Phone cache unbounded | per-machine folder, 500 MiB shared LRU budget with pinning, wiped on machine switch (s8) |
