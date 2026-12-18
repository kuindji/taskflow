# Plan review round 1 (gpt-6.2-sol), 2026-12-18

7 blockers, 11 majors. All accepted. Checked against code by Claude: 1 (auth.ts loopback public branch needs Mobile Access; server.ts dispatches only the pair exchange for `mobile-public`), 5 (drivers emit their own user items, e.g. claude-driver `dispatchPromptTurn`), 7 (`checkMobileProtocol` returns `backend-outdated` when `current < app`). The rest are design gaps, accepted on reading.

| # | Finding | Fix |
|---|---|---|
| 1 B | Token-only request can't pass auth | new `media` verdict + `media-token` principal (00-design Architecture, s2 2.3) |
| 2 B | Grants outlive revocation | claims bind `sid`/`msid`, rechecked at redemption; mobile `no-store` (00-design, s2 2.2) |
| 3 B | Store containment, ancestors, fd ownership | one `openMediaFile` path, pinned store root, server-generated names, fd closed on every path (s2 2.1, 2.3) |
| 4 B | Upload/claim races, unbounded storage | `wx` part + `link`, batch validation, claim by copy, per-session pending and store budgets (s4 4.1) |
| 5 B | Duplicate user items, ids dropped | ids forwarded through store and handler; drivers' own user items carry attachments (s4 4.2) |
| 6 B | No cross-origin transport for upload/copy | CORS `*` + OPTIONS on media routes; fetch-based copy/save; CORS-less third-party fallbacks (00-design, s6 6.3, s7) |
| 7 B | Protocol bump locks phones out | no bump; `SystemInfo.media` capability; connection publishes origin + support (00-design, s8 8.1) |
| 8 M | Store lifecycle keyed wrong | owner-independent store by session id; TaskStore deletion paths and ref sweep (s2 2.1). Compaction reclaim declined: media lives with the session, within a budget (00-design) |
| 9 M | Attachment lookup, replay | `att/<id>.json` manifest, display names, fields carried through replay/upserts/pages (s2, s4, 00-design) |
| 10 M | Async save reorders events | synchronous sink, 32 MiB per item; ACP both forms; merge by index (s3) |
| 11 M | Codex generation ordering | per-turn tracking, late update of the same item, standalone item (s3 3.3) |
| 12 M | Cache has no idle refresh / reconnect | `retain` scheduling by `expiresAt`, `mintFresh`, reconnect retry, rebuild on origin change (s4b 4b.1, s5 5.1) |
| 13 M | URL rewriting loses info | classify raw destination once; img-only scheme rules (s1 1.3, s5 5.2) |
| 14 M | Renderer API fields/presses | actual `url`/`altText`, block-owned presses, audio links (s8 8.2, s9) |
| 15 M | Settled sources never re-resolve | `key={generation}`, reject for non-direct, ATS note (s8 8.2, 00-design) |
| 16 M | Client-side untrusted media | SVG sanitiser + size caps, download/decode/frame limits (00-design, s8, s9) |
| 17 M | Tracks not independent | new Section 4b; real dependencies in the index; draft disposal; feed-row memo (s4b, s8, s10) |
| 18 M | Verification can't exercise paths | fake-sdk integration tests per driver; real-agent sandbox; Electron packaged + SSH; iPhone over Tailscale (s11) |
