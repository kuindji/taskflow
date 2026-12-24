# Chain protocol: server scan

One fresh Opus session per section, so each keeps a small context. The owner approved the plan, the chain and Opus reviews on 2026-12-24. No Codex in this work, neither as implementer nor as reviewer.

## Every session

1. Read `handoff.md`, the index `../2026-12-24-server-scan.md`, the spec, and the one section file named under **Next step**. Use superpowers:executing-plans.
2. Do that one section, test first, with the plan's commits. Work on `main`. No branches, no worktrees, no push, no co-author line.
3. **Review.** Start one fresh Opus subagent (`model: opus`). Give it the section file, the spec and the commit range, not your opinion. Ask for bugs, deviations from the plan and missing tests. Check each finding yourself, fix the confirmed ones, commit. If a blocker or major was confirmed, have the fixes reviewed once more. Still a confirmed blocker or major after round 3: stop.
4. Update `handoff.md`: the status row, deviations, facts the next section needs, and **Next step**. Commit it.
5. Start the next session, then close your own:

```bash
taskflow-cli agent run claude --model opus --label "Server scan · section <N>" \
  --prompt "Continue the server scan work. Follow docs/superpowers/plans/2026-12-24-server-scan/chain.md exactly: read handoff.md and do the section named under Next step."
taskflow-cli session close
```

If starting the next session fails, don't close yours: write the error in `handoff.md` and notify.

## Stop instead of going on

Write the reason under **Next step**, commit, run `taskflow-cli notify "Server scan: <why>"`, and leave your session open when:

- a decision is the owner's (Section 4, Step 5 names one);
- the plan is wrong in a way that changes what the owner approved in the spec;
- tests or typecheck fail and the section can't fix it;
- Section 4 is done. Then also have one Opus subagent review the whole range from the base commit, and report what was and wasn't checked.

A small mistake in the plan is yours to fix: make the smallest change that keeps the step's intent and note it under Deviations.

## Shared machine

- Other sessions commit to `main` in this checkout at the same time. Stage your own files by path, never `git add -A` or `git commit -a`. Don't stash, reset or touch files you didn't change.
- Failing tests in files another session is changing: check with `git status` and `git log` before treating them as yours.
- Stop only processes you started. The running Taskflow app hosts these sessions: never restart or quit it.
