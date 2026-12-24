# Chain protocol: unsent answers

The owner approved the plan on 2026-12-24: one fresh Taskflow session per section, Opus reviews each section.

- **Implementer:** the session itself writes the code.
- **Reviewer:** a fresh Opus subagent (Agent tool, `model: opus`). Not Codex.
- **Where:** the main checkout, branch `main`, local commits. No worktree, no branch. Another chain (server scan) commits here too: stage by name, leave its files alone, never `git add -A`, a bare `git stash`, or a reset. If a file you need has its uncommitted changes, wait for its commit or stage only your own hunks.

## Every session

1. Read `handoff.md`, the index (`../2026-12-24-draft-reminders.md`), your section, and the parts of the spec it covers.
2. Do only the section under **Next step**, task by task, tests first. One commit per task, as the plan says, without trailers.
3. Run the section's checks. Run independent ones in one call and collect each exit code.
4. Have the section reviewed (below). Verify each finding against the code, fix the confirmed ones with a failing test first, and have the fixes reviewed again until no confirmed finding of weight is left.
5. Update `handoff.md`: the next step, commits, what the next section needs to know, deviations from the plan. If something changes a later section, change that section's file. Commit it. Log commits with `taskflow-cli log commit`.
6. Never push, bump the version or upload.
7. Unless you stopped at a gate, start the next session and close this one:

   ```bash
   taskflow-cli agent run claude --label "Unsent answers · S<N>" \
     --prompt "Follow docs/superpowers/plans/2026-12-24-draft-reminders/chain.md: read handoff.md and do only the section under Next step."
   taskflow-cli session close
   ```

## Review

The reviewer gets: the section's commit hashes (other work is mixed into the history, so no range), the spec, the section file, and the index with its Global Constraints and Review Focus. It reads only. Tell it that product decisions are settled, and ask for event orders that lose typed text, bring sent text back, leave a stuck row or loop, for deviations from the plan, and for tests that would pass with the code broken. Findings with file, line and sequence; no style remarks. Don't tell it what you think of the code.

## Gates: stop and tell the owner

- Something needs a change to the spec.
- A check fails for a reason outside the section and blocks it.
- The end of Section 5: the owner tries it.
