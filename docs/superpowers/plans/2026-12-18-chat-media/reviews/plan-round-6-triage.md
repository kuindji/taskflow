# Plan review round 6 (gpt-6.2-sol), 2026-12-18

1 blocker, 4 majors, 2 minors. All accepted. Checked by Claude: 1 (`T3NativeImageViewer.finish()` removes every prepared file, `:167`).

| # | Finding | Fix |
|---|---|---|
| 1 B | Copied viewer deletes borrowed cache files | per-file `owned` flag; Swift cleans only its own temp files; JS releases leases (s9) |
| 2 M | Upload publication re-enters its own session queue | live-only check inside the held queue, bound to the live generation (00-design) |
| 3 M | Sweep can delete a publishing upload's manifest | one lock per pending id for publication, promotion and sweep (s4) |
| 4 M | Limits admit prompts providers can't take | attachments ≤ 3.75 MiB each / 20 MiB per message, client downscaling, Codex `localImage` (00-design, s1, s4, s4b, s7, s10) |
| 5 M | Copy image decode limit not enforceable for all formats | copy only png/jpeg/gif/webp, 50 MiB streaming cap, header dimensions first (s6) |
| 6 m | Reference-style images missing from galleries | `markdownImageSources` moves to 4b with a real parser (s1, s4b) |
| 7 m | Duplicate mints for phone thumbnails | `whenReady` shares the retained request; downloads coalesced per resource (s4b, s8) |
