# Chain protocol: TSK-7 Pen icons

This work runs as a chain of fresh Claude sessions (Opus), one step per session, so each keeps a small context. Every session follows this file.

## Every session

1. Read `handoff.md` (status and the **Next step** line), then the plan index `../2026-12-02-pen-icons.md`. Read only the files your step needs.
2. Do exactly the one step named under **Next step**. Don't start the following one.
3. Before handing off:
   - commit your work in each repo you touched (no `Co-Authored-By` or other trailers);
   - update `handoff.md`: the status row, facts the next step needs, the new **Next step** line; commit it (Taskflow);
   - `task-tray log add TSK-7 --type info "<one line>"`, plus `--type commit` for each commit.
4. Start the next session, then close this one:

```bash
taskflow-cli agent run claude --model opus --effort high --permission-mode bypassPermissions \
  --label "TSK-7 · <next step short name>" \
  --prompt "Continue TSK-7 (Pen icons). Follow docs/superpowers/plans/2026-12-02-pen-icons/chain.md exactly: read handoff.md and do the step named under Next step."
taskflow-cli session close
```

Stop the chain (don't start a next session) and run `taskflow-cli notify "TSK-7: <why>"` instead when:
- an owner gate is reached (end of Section 1, Section 2's pending redraws, end of Section 4 Task 1);
- a step is blocked on a decision only the owner can make;
- tests or typecheck fail in a way the step can't fix without changing the design;
- a review loop hits its round cap;
- the last step is done.

Write the reason under **Next step** in `handoff.md` before notifying. When the owner answers a gate, they restart the chain; record their answer under "Owner picks" first.

Taskflow: don't push. BearingKind: push where the section says so.

## Plan review steps ("Plan review round N")

Reviewer: gpt-6.2-sol through Codex, Mode B (read the `codex-review` skill first; pin `-m gpt-6.2-sol`; leave reasoning effort at the default; run in the background and wait in this session).

```bash
R=docs/superpowers/plans/2026-12-02-pen-icons/reviews
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir ~/Projects/BearingKind/main \
  -o $R/round-N.md - < $R/round-N-prompt.md > $R/round-N.log 2>&1
```

The round 1 prompt asks Codex to read the spec, the plan index and the four section files, check them against both repos' real code, and report blockers / majors / minors with file:line evidence. Later rounds also check that the previous round's fixes hold. Check the report is non-empty and the log ends with a completed turn.

Then:
1. Verify every finding against the real code yourself. Record one line per finding in `reviews/round-N-triage.md`: `confirmed` / `rejected`, plus why.
2. Fold confirmed findings into the section files (and the spec under a new "Amendments" heading when they change the design). Add a line to "Plan review log" in the plan index.
3. Any confirmed blocker or major: next step is "Plan review round N+1". Only minors or nothing: next step is "Implement Section 1".
4. Round cap: if round 3 still has a confirmed blocker or major, stop and notify.

## Implementation steps ("Implement Section K")

- **Sections 1, 2 and 4:** this Opus session implements them itself. The drawing work is visual and iterative; look at the rendered page (Taskflow browser tab, screenshots) rather than trusting the code.
- **Section 3:** gpt-6.1-sol implements, this session briefs and verifies:
  - Brief (`reviews/impl-3-brief.md`): "Implement docs/superpowers/plans/2026-12-02-pen-icons/03-taskflow-swap.md exactly as written. Read first: the plan index (Global Constraints, Cross-section interfaces, Review Focus) and handoff.md. Make no design decisions; if a step is wrong against the real code, make the smallest fix that keeps its intent and list it under Deviations. TDD order. Commit at each Commit step with the plan's message, no trailers, never push, no branches. Format only changed files with `bun fmt <files>`. Stop before Task 3 Step 5 (visual check); I do that." Run `codex exec -m gpt-6.1-sol -s danger-full-access -C "$PWD" -o reviews/impl-3-report.md - < reviews/impl-3-brief.md > reviews/impl-3.log 2>&1` in the background and wait.
  - Verify: read `git diff <base>..HEAD` against the section; CLAUDE.md rules; run the section's checks yourself; then do Task 3 Step 5 yourself.

After implementing (any section):
1. Record the base commit(s) before starting (`git rev-parse HEAD` in each repo).
2. Section review by gpt-6.2-sol in a fresh Codex context. Taskflow diff: Mode A, `codex exec review --base <base> -m gpt-6.2-sol -c sandbox_mode=read-only > reviews/impl-K-review.md 2> reviews/impl-K-review.log`. BearingKind diff: its `main` carries other agents' commits, so don't use `--base` there. Write `git -C ~/Projects/BearingKind/main diff <base>..HEAD -- assets/baby-sleep-tracker/icons assets/taskflow packages/pen-icons .gitignore > reviews/impl-K-bk.diff` and run Mode B (`codex exec -m gpt-6.2-sol -s read-only -C ~/Projects/BearingKind/main -o reviews/impl-K-review.md - < reviews/impl-K-review-prompt.md`), the prompt pointing at that diff file and the section file.
3. Verify each finding yourself; record `confirmed` / `rejected` in `reviews/impl-K-triage.md`; fix confirmed ones test-first. One round per section unless a confirmed blocker's fix is large.
4. Record deviations and commits in `handoff.md`.

Next steps in order: Plan review rounds → Implement Section 1 (stops at owner gate) → Implement Section 2 → Implement Section 3 → Implement Section 4 Task 1 (stops at owner gate) → Implement Section 4 Task 2 → Final review (whole Taskflow range with gpt-6.2-sol, Mode A, base = the Section 3 base) → stop and notify the owner that TSK-7 is ready for review and push.
