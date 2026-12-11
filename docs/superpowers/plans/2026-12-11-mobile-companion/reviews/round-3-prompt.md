# Plan Review Request — Round 3 (TSK-11 Mobile companion and SDK sessions)

This is **Round 3** (final plan review round). All 4 blockers, 9 majors, and 2 minors from Round 2 (`docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-2.md`, triaged in `round-2-triage.md`) have been folded into the spec, plan index, and Sections 01–10.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Round 2 report & triage: `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-2.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/reviews/round-2-triage.md`
- Sections `01` through `10` under `docs/superpowers/plans/2026-12-11-mobile-companion/`.

## What to verify in Round 3

1. Verify every Round 2 blocker (mobile `initCommand`/`cwd`/`master` rejection & scoped broadcasts, ephemeral `sdk-agent` scoped tokens, origin-bound `Bearer` + `taskflow.mobile.<token>` replacing cookies, two-phase lock-safe `drainOwnerSessionsForRemoval`), every major (init timeout shell stop + setup failure, Windows `POST /api/system/shutdown`, TUI CLI pinning + verbatim resume `agentOptions`, client subscribe buffer-merge + `SDK_SESSION_HISTORY_PAGE` + whole-frame budgets, Claude `executable` + `spawnClaudeCodeProcess` native+JS smoke tests, Codex `--experimental` schema flag & `thread/resume` policy, ACP v1 vs v2 capability paths / `replayFrom` / `state_update` / `allow_always`, Tailscale ownership record rejecting unknown dead targets & post-bind startup, actual root+Electron packaging scripts & real Electron spawn check), and both minors (`config.mobileDir` + typed settings fixtures in S06, `/mobile/THIRD_PARTY_LICENSES.txt`) hold cleanly and consistently across all documents.
2. Report ONLY genuine remaining **Blockers**, **Majors**, or **Minors** with exact `file:line` references in both the plan/spec and the real Taskflow codebase (`f2dcf667`).
