# Chain protocol: TSK-11 Mobile companion and SDK sessions

This plan runs as a chain of fresh sessions, one section (or pre-gate task) per session, so each keeps a small context.

**Since 2026-12-16 (owner):** the chain runs in **T3 Code** threads, not Taskflow sessions. Claude implements; Sol (`gpt-6.2-sol`, Codex CLI) only reviews. Ask the owner before chaining each next stage. When approved, launch the next stage as a new T3 thread bound to this worktree (`t3_thread_launch` with `workspaceStrategy: { type: "existing_worktree", worktreePath: "<this worktree>" }`, a `TSK-11 · <step>` title, and a message pointing at this file + `handoff.md`). There is no `taskflow-cli` here; skip its logging steps (TaskTray `task-tray` still works). The Neon/`taskflow-cli` instructions below are historical.

## Every session

1. Read `handoff.md` (status and **Next step**), the plan index `../2026-12-11-mobile-companion.md`, and the spec `docs/superpowers/specs/2026-12-11-mobile-companion-design.md` (only the parts relevant to your section), then your section file.
2. Execute only the one step named under **Next step**. Do not start the following section.
3. Record the base commit (`git rev-parse HEAD`) before making edits.
4. Before handing off:
   - Run the section's tests, workspace typechecks, `bun run lint`, and `bun fmt <changed files>`.
   - Run a section diff review with Codex `gpt-6.2-sol` (Mode A: `R=docs/superpowers/plans/2026-12-11-mobile-companion/reviews && codex exec review --base <base> -m gpt-6.2-sol -c sandbox_mode=read-only > "$R/impl-K-review.md" 2> "$R/impl-K-review.log"`). Verify every finding yourself, write `$R/impl-K-triage.md`, and fix confirmed findings test-first. Keep review loops pragmatic: stop once clean or once only minor/synthetic P2/P3 edge cases remain, and treat approaching round 8–10 as a hard sanity-check ceiling (do not loop past 8 rounds unless a confirmed P0/P1 blocker remains; if P0/P1 blockers still appear near round 10, stop and reassess or notify the owner).
   - Commit your work with no `Co-Authored-By` or other trailers. Never push.
   - Update `handoff.md` (status row, commits, facts for next step, deviations, new **Next step**) and commit it.
   - Log progress in TaskTray (`task-tray log add TSK-11 --type info "..."`, `task-tray handoff set TSK-11 "..."`) and in `taskflow-cli`.
5. Unless stopping at an owner gate below, launch the next chained session on **Neon** (never default Claude) and close this session:

```bash
taskflow-cli agent run antigravity --model gemini-4-neon-high --effort high --mode accept-edits --dangerously-skip-permissions \
  --label "TSK-11 · <next step short name>" \
  --prompt "Continue TSK-11 (Mobile companion). Follow docs/superpowers/plans/2026-12-11-mobile-companion/chain.md: read handoff.md and execute only the step named under Next step." \
  && taskflow-cli session close
```

## Gates where the chain stops for the owner

Stop and notify the owner (`taskflow-cli notify "TSK-11: <why>"`) instead of launching the next session at:
- **Plan approval:** after plan reviews reach zero confirmed blockers and majors.
- **Section 8 Task 0 (Mobile UI preview gate):** interactive iPhone-viewport HTML previews are served over loopback in a Taskflow browser tab (`taskflow-cli devserver add` + `taskflow-cli browser open`, never `file://`). Keep the preview server running, record its PID and URL in `handoff.md`, and stop for the owner's visual approval before coding `packages/mobile`.
- **End of Section 8 (Stage 1 owner gate):** Mobile Companion PWA + Tailscale + SDK drivers + real packaged Electron spawn checks complete. Record the Stage 1 commit range and packaging results in `handoff.md`, and stop for the owner to test on their real iPhone over Tailscale and approve starting Stage 2 (Section 9).
- **End of Section 10:** Stage 2 + final full-range review complete; ready for owner review and push.
- Any blocked decision or failing check that requires a spec change.

## Plan review steps

Reviewer: `gpt-6.2-sol` via Codex Mode B (`R=docs/superpowers/plans/2026-12-11-mobile-companion/reviews && codex exec -m gpt-6.2-sol -s read-only -C "$PWD" -o "$R/round-N.md" - < "$R/round-N-prompt.md" > "$R/round-N.log" 2>&1`).
Verify every finding against the real codebase, write `reviews/round-N-triage.md`, fold confirmed fixes into the spec and section files, and update the index's Plan review log. Repeat until zero confirmed critical, blocking, or major findings remain (owner instruction, 2026-12-11).
