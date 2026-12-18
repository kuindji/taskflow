# Section 3 review triage

Sol (`gpt-6.2-sol`, prompted review of 6cddc5f2, 839fdcb4, 8675c679 via a diff file, framed as an app code review, no web search). No blockers. Fixes in 041aa84a (Opus subagent, checked by me).

| # | Finding | Verdict | Action |
|---|---|---|---|
| M1 | Per-item 32 MiB cap resets when a new sink is made (resume) | Confirmed | Fixed: the sink seeds an item's usage from its stored files the first time it sees the item; test with two sinks |
| M2 | ACP keeps raw base64 `images` on the accumulated tool call for the whole turn | Confirmed | Fixed: `mergeAcpToolCall` no longer copies `images`; `recordToolImages` strips them; only `imageKeys` + `outputImages` stay |
| M3 | ACP can save an image after close has begun (its upsert is suppressed) | Confirmed (cost: a stray file until the session is deleted) | Fixed: the driver wraps the sink; null once close, force-stop, process exit or launch cancel began |
| M4 | Codex carried images forward only via `activeItemsById`; a re-emit after completion dropped them | Confirmed | Fixed: separate per-item image map (64 most recent items) drives carry-forward |
| M5 | Codex gave generated images to a `partial_answer`, `commentary` or empty answer | Confirmed (schema phases: `commentary`, `partial_answer`, `final_answer`) | Fixed: only phase absent/`final_answer` with non-empty text is eligible; otherwise the standalone item |
| m1 | ACP de-dup hashed the base64 text (padded vs unpadded = two slots) | Confirmed | Fixed: `toolImageDigest` hashes decoded bytes (over-limit bodies by text) |
| m2 | ACP tool with no kind stores an image, then becomes `read` → unused stored file | Real, declined | The file only costs budget and dies with the session; deferring writes until the kind settles adds state for no visible gain |
| m3 | A late Codex image for a turn evicted past 16 recreated empty state and could overwrite its standalone item | Confirmed | Fixed: ignored |
| m4 | Tests: Codex "later upserts" sent none; Claude repeat could pass on the original upsert; no compaction case | Confirmed | Fixed: tests assert a new upsert with images; session-manager test forces `compactSdkLogBuffer` and checks both fields survive |

Open note (not a finding): ACP `rawOutput` is stored as received and may hold base64 image data; unchanged from before Section 3.

Compatibility: Codex CLI 0.179.0 on this machine has `imageGeneration` items with `savedPath` in its app-server schema; live emission not yet seen in a real session.
