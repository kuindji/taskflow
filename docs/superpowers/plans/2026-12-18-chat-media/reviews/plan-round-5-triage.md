# Plan review round 5 (gpt-6.2-sol), 2026-12-18

6 majors, 1 minor. All accepted (implementation-level details; no design change).

| # | Finding | Fix |
|---|---|---|
| 1 M | Saved transcripts have no live owner for the final check | persisted owner validated under `sessionQueue` (00-design, s2 test) |
| 2 M | Negative/fractional `sizeBytes` corrupt the ledger | safe integer 1..10 MiB before reserving; `reserve` throws otherwise (s2, s4) |
| 3 M | Restart loses pending display names | `pending/<id>.json` written at publish; orphan pairs swept (s4) |
| 4 M | Promotion races session close | promotion under the session mutation queue, fences checked first (s4) |
| 5 M | Swift viewer bypasses the cache | null initial slots, leased local originals via `updateFile`, no native copies (s9) |
| 6 M | Block presses lack message context | message-level `MessageMediaContext` with `openItem` (s8) |
| 7 m | Media metadata vs tiny history pages | bounded arrays; oversized single item admitted alone (00-design) |
