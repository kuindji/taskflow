# Handoff: chat media (TSK-20)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-18-chat-media.md`. Design and decisions: `00-design.md`. TaskTray: `TSK-20` (keep it `in-progress`, a `commit` log entry per commit, handoff before you stop).

## Next step

**Section 1** (shared types and helpers). Plan review is done (8 rounds). After each section: Sol review of that section's commits (`codex-review` Mode A, `--commit`/`--base`), verify findings, fix, record triage in `reviews/sN-triage.md`.

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| – | Investigation + owner decisions | done 2026-12-18 | – |
| – | Plan | written | – |
| – | Plan review | R1: 7 B + 11 M folded; R2: 3 B + 13 M, folded except B1 (declined, threat model) and part of B3 (reviews/plan-round-*-triage.md); R3: 1 B + 9 M + 1 m, all folded; R4: 1 B + 8 M, all folded; R5: 6 M + 1 m, all folded; R6: 1 B + 4 M + 2 m, all folded; R7: 1 B + 4 M + 1 m, all folded; R8: 5 M + 1 m, folded, not re-reviewed. Review stopped (reviews/plan-round-*-triage.md) | 6d36abdf..(R8 fold commit) |
| 1–11 | … | – | – |

## Facts for every section

- **Worktree is shared** with other sessions (TSK-15/16/17/18/19/21/22). Stage by explicit path; never `git add -A`, stash, reset, checkout `.`, rebase, amend others' commits, or push. No commit trailers.
- **t3code clone:** `git clone https://github.com/pingdotgg/t3code` into your session scratchpad (2.4 GB, takes ~5 min), use HEAD `9fee7d719e` (`git checkout 9fee7d719e`). Paths in the sections are relative to the clone.
- **Tests:** UI tests from the repo root, one file at a time (`mock.module` leaks). Backend: `bun test <file>`.
- **Worktree `bun install`:** needs a temporary `.worktrees/@kuindji` symlink (pen-icons `file:` path); remove it afterwards (see `../2026-12-11-mobile-companion/handoff.md` "Worktree pen-icons quirk").
- **Dev backend sandbox, simulator, device recipes:** `../2026-12-16-native-mobile-app/handoff.md` sections 3–7 facts.
