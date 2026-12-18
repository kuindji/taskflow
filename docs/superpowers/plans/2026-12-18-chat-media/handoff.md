# Handoff: chat media (TSK-20)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-18-chat-media.md`. Design and decisions: `00-design.md`. TaskTray: `TSK-20` (keep it `in-progress`, a `commit` log entry per commit, handoff before you stop).

## Next step

**Section 3** (`s3-backend-tool-images.md`). Then 4, 4b; afterwards the desktop track 5→6→7 and the mobile track 8→9→10, then 11. After each section: Sol review of that section's commits, verify findings, fix, record triage in `reviews/sN-triage.md`.

Sol review recipe: commits are interleaved with other sessions', so use `codex exec` (Mode B) with `git show <sha>…` dumped to a diff file in your scratchpad and `--add-dir` for it. Frame the prompt as an app code review and say "no web search": a security-framed run with a web search was cut off by OpenAI's content filter and wrote no report. Opus subagents (one per task, foreground, strict brief pointing at the plan task + the API of what exists) worked well for Section 2.

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| – | Investigation + owner decisions | done 2026-12-18 | – |
| – | Plan | written | – |
| – | Plan review | R1: 7 B + 11 M folded; R2: 3 B + 13 M, folded except B1 (declined, threat model) and part of B3 (reviews/plan-round-*-triage.md); R3: 1 B + 9 M + 1 m, all folded; R4: 1 B + 8 M, all folded; R5: 6 M + 1 m, all folded; R6: 1 B + 4 M + 2 m, all folded; R7: 1 B + 4 M + 1 m, all folded; R8: 5 M + 1 m, folded, not re-reviewed. Review stopped (reviews/plan-round-*-triage.md) | 6d36abdf..(R8 fold commit) |
| 1 | Shared types and helpers | done, reviewed (reviews/s1-triage.md) | b652f270, bbce90dc, 2eea0a4d, fix 2ca3be4b |
| 2 | Backend media access | done, reviewed (reviews/s2-triage.md) | e18491c1, 008c7f14, e9ea7bdf, 22a695e9, fix 5a8e1556, triage 6f12b7fa |
| 3–11 | … | – | – |

## Facts for every section

- **Worktree is shared** with other sessions (TSK-15/16/17/18/19/21/22). Stage by explicit path; never `git add -A`, stash, reset, checkout `.`, rebase, amend others' commits, or push. No commit trailers.
- **t3code clone:** `git clone https://github.com/pingdotgg/t3code` into your session scratchpad (2.4 GB, takes ~5 min), use HEAD `9fee7d719e` (`git checkout 9fee7d719e`). Paths in the sections are relative to the clone.
- **Tests:** UI tests from the repo root, one file at a time (`mock.module` leaks). Backend: `bun test <file>`.
- **Worktree `bun install`:** needs a temporary `.worktrees/@kuindji` symlink (pen-icons `file:` path); remove it afterwards (see `../2026-12-11-mobile-companion/handoff.md` "Worktree pen-icons quirk").
- **Dev backend sandbox, simulator, device recipes:** `../2026-12-16-native-mobile-app/handoff.md` sections 3–7 facts.

## Facts from Sections 1–2

- `classifyMarkdownMediaSource` rewrites `//host/x` to `https://host/x` (clients need no prefixing). `decodeUriPath` (media-kind.ts) is the one lenient percent-decoder.
- Backend media: `services/media/{payload-signer,media-store,open-media-file,media-access}.ts`; route `api/routes/media-routes.ts` + `api/media-route-match.ts`. `index.ts` builds one `mediaStore` (passed to TaskStore, `init()` awaited) and one `mediaAccess` (~:387). `toolOutputImage` (~:402) and `attachment` (~:403) deps return null: Sections 3 and 4 replace them. Upload POST answers 404 until Section 4.
- `openMediaFile` needs an already-canonical path. `MediaError` messages reach clients as "Media not-found|forbidden|not-media".
- `MediaAccessDeps` session hooks (built by `mediaSessionHooks(...)` in media-access.ts, used by index.ts and the tests): `sessionContext(sid, audience: "local" | "mobile")` (= `sessionLifecycle.getMediaSessionContext`; local may read master sessions, mobile may not), `mobileEligible(sid)` (async), `mobilePairingActive(msid)` (sync). One `sessionChecks` path decides mint, pre-open and post-open; expiry is in the final sync step.
- File claims carry `mime` from the literal path (a `shot.png` symlink to an extensionless file is served as image/png); display name = literal basename.
- Every media type gets a weak ETag/304; audio/video and mobile claims get `private, no-store`. A stream slot is held until its fd close settles.
- Signer API: `sign(claims: unknown)`, `verify(token, typeGuard)`.
