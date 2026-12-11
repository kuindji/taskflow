# Chain protocol: TSK-11 Mobile companion and SDK sessions

This plan runs as a chain of fresh sessions, one section per session, so each keeps a small context.

## Every session

1. Read `handoff.md` (status and **Next step**), the plan index `../2026-12-11-mobile-companion.md`, and the spec `docs/superpowers/specs/2026-12-11-mobile-companion-design.md` (only the parts relevant to your section), then your section file.
2. Execute only the one step named under **Next step**. Do not start the following section.
3. Record the base commit (`git rev-parse HEAD`) before making edits.
4. Before handing off:
   - Run the section's tests, workspace typechecks, `bun run lint`, and `bun fmt <changed files>`.
   - Run a section diff review with Codex `gpt-6.2-sol` (Mode A: `codex exec review --base <base> -m gpt-6.2-sol -c sandbox_mode=read-only > reviews/impl-K-review.md 2> reviews/impl-K-review.log`). Verify every finding yourself, write `reviews/impl-K-triage.md`, and fix confirmed findings test-first.
   - Commit your work with no `Co-Authored-By` or other trailers. Never push.
   - Update `handoff.md` (status row, commits, facts for next step, deviations, new **Next step**) and commit it.
   - Log progress in TaskTray (`task-tray log add TSK-11 --type info "..."`, `task-tray handoff set TSK-11 "..."`) and in `taskflow-cli`.

## Gates where the chain stops for the owner

Stop and notify the owner (do not auto-launch the next section) at:
- End of plan reviews (if round 3 still has a confirmed blocker/major, or before starting implementation when the task is planning-only).
- **End of Section 8 (Stage 1 owner gate):** Mobile Companion PWA + Tailscale + SDK drivers + clean packaging checks complete. Record the Stage 1 commit range and packaging results in `handoff.md`, and stop for the owner to test on their real iPhone over Tailscale and approve starting Stage 2 (Section 9).
- **End of Section 10:** Stage 2 + final full-range review complete; ready for owner review and push.
- Any blocked decision or failing check that requires a spec change.

## Plan review steps

Reviewer: `gpt-6.2-sol` via Codex Mode B (`codex exec -m gpt-6.2-sol -s read-only -C "$PWD" -o reviews/round-N.md - < reviews/round-N-prompt.md > reviews/round-N.log 2>&1`).
Verify every finding against the real codebase, write `reviews/round-N-triage.md`, fold confirmed fixes into the spec and section files, and update the index's Plan review log. Repeat if any confirmed blocker or major remains (cap: 3 rounds).
