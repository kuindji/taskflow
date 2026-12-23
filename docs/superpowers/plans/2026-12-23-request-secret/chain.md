# Chain protocol

The owner approved the plan on 2026-12-23: Claude implements, Neon reviews, one section per fresh Taskflow session.

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** Neon, Antigravity's model, with the owner's Antigravity settings from Taskflow. It runs in the background from your own session, never as a Taskflow session. Not Codex.
- **Where:** this worktree, branch `task/tsk-67-work-item`. Never `cd` to the main checkout. Never use bare `git stash`.

Each session:
1. Read `handoff.md`, then the plan index, then only your section's file and the parts of the spec it covers. Work in this worktree and branch. No new branches, no push, no merge.
2. Implement the section task by task, test first, one commit per task. Stage files by name. No co-author lines. Leave `bun.lock` alone.
3. Run the tests of the packages you touched, typecheck, and lint with the config copy. Run independent suites in parallel. Backend suite and typecheck: `docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh` from the repo root.
4. Have the section's commits reviewed (below). Verify each finding in the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left. After eight rounds, stop and tell the owner.
5. Update `handoff.md` (status, commits, facts, differences from the plan, next step) and commit it. If the work showed that a later section is wrong, fix that section's file too. If that change is large, the next session is a plan review instead of the next section.
6. Log commits and edited files with `taskflow-cli log`, and update TaskTray TSK-67's log and handoff.
7. Clean up your scratch folders, sandbox backends, test chats, simulators and review files. Only delete what you created. Keep `/private/tmp/tsk67-t3code` until Section 6.
8. Start the next session, then close yourself:
   `taskflow-cli agent run claude --model opus --task 4d576adb-4b19-4367-8932-a3a3c1873b20 --label "Ask for a key · S<N>" --prompt "Continue TSK-67. Follow docs/superpowers/plans/2026-12-23-request-secret/chain.md: read handoff.md and do only the section under Next step."`
   Check that it returned a session, then `taskflow-cli session close`. Don't pass effort or permission flags.

## Review

Make a `mktemp -d` folder (`$ART`) with `section.diff` (`git diff <last reviewed commit>..HEAD -- packages`) and `prompt.md`. The prompt names the diff, the spec, the section file, the Global Constraints and "Decided in review" in `handoff.md`. It asks for P1 and P2 problems only, with file and line, as the answer. It says that settled decisions are not up for debate and forbids edits, commits, network calls and other agents. Run it as a background command:

```bash
read -r MODEL EFFORT MODE < <(python3 -I -c 'import json,pathlib; a=json.loads((pathlib.Path.home()/".config/taskflow/settings.json").read_text())["antigravity"]; print(a["defaultModel"],a["defaultEffort"],a["mode"])')
agy --model "$MODEL" --effort "$EFFORT" --mode "$MODE" --dangerously-skip-permissions --add-dir "$ART" \
  -p "Read $ART/prompt.md and do exactly what it says." > "$ART/report.md" 2> "$ART/log" < /dev/null
```

An empty report means the run failed. These settings allow edits, so compare `git status --short` and `git rev-parse HEAD` before and after.

## Gates

Stop the chain and tell the owner, without starting the next session, when:
- something needs a decision that changes what the owner approved;
- a check keeps failing and you can't find out why;
- Neon can't run;
- Section 6 is done: the owner tries it.
