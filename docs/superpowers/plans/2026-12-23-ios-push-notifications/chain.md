# Chain protocol: iOS push notifications

One section per fresh Taskflow session, so each keeps a small context (owner, 2026-12-23).

- **Implementer:** Claude Opus, for every section. The session writes the code itself.
- **Reviewer:** Neon (`gemini-4-neon-high`, `agy`), for every section and the final review. If it is out of quota or fails twice, use Sol (`gpt-6.2-sol`, `codex-review` skill) for that round and say so in the handoff.

## Every session

1. Read `handoff.md`, then the index (`../2026-12-23-ios-push-notifications.md`), then your section. Read only the parts of the spec your section covers.
2. Do only the section under **Next step** in the handoff. Record `git rev-parse HEAD` and `git status --short` before any edit.
3. Work in `.worktrees/work-on-tsk-60` on branch `task/work-on-tsk-60`. Stage by file name, never `git add -A`. Never commit, revert or format changes you didn't make.
4. Work test first, task by task, and run the section's checks. If a check fails for a reason outside your section, show that it also fails without your changes.
5. Review your own commits (below). Check every finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left. Eight rounds is the ceiling; then stop and report.
6. Commit as the section says, without `Co-Authored-By` or other trailers. Never push, merge, bump the version or upload to TestFlight.
7. Update `handoff.md` (status, commits, facts, deviations, **Next step**) and commit it. Log commits and files with `taskflow-cli log`, and commits and the handoff in TaskTray TSK-60.
8. Delete build output, simulators' leftovers and temporary files you made.
9. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --model opus \
     --label "Push · S<N>" \
     --prompt "Continue TSK-60. Follow docs/superpowers/plans/2026-12-23-ios-push-notifications/chain.md: read handoff.md and do only the section under Next step."
   ```

   Don't pass effort or permissions: they come from the owner's Settings. Check that it returned a session, then `taskflow-cli session close`.

## Review

Put the diff of your own commits, the prompt and the reports in a `mktemp -d` folder. The prompt names the diff file, the spec, the section file and the Global Constraints, asks for P1/P2 problems with file and line, says the plan's decisions are not up for debate, and forbids edits, network calls and running agent CLIs. Run it in the background.

```bash
agy -p "$(cat "$ART/prompt.md")" --model gemini-4-neon-high --mode plan --dangerously-skip-permissions --add-dir "$ART" > "$ART/report.md" 2> "$ART/log"
```

- Don't pass an effort flag. An empty report means the run failed, not that the code is clean.
- Afterwards compare `git status --short` with before: plan mode should leave the tree alone.
- Check claims that an Apple or Expo API doesn't exist against the installed headers and types.

## Gates: stop, write it in the handoff, tell the owner, don't chain

- Something needs a change to the spec, or a check fails for reasons outside the section.
- **Section 6:** signing fails because the app ID has no push capability.
- **Section 7, before Task 7.2:** the owner's push key and iPhone are needed. Finish 7.1 first. Never open or read the `.p8` file.
- **End of Section 7:** merge, version bump, push and TestFlight are the owner's to ask for.
