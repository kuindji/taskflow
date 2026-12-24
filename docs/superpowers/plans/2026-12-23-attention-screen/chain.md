# Chain protocol: attention screen

The owner approved the plan on 2026-12-23: Claude implements, Neon reviews, one section per fresh Taskflow session.

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** Neon, Antigravity's model (owner, 2026-12-23), with the owner's Antigravity defaults from Taskflow. Run it in the background from your own session, not as a Taskflow session: the owner doesn't want a tab for it. Not Sol.
- **Where:** this worktree, branch `task/implement-the-attention-screen`. Never `cd` to the main checkout. Never use bare `git stash`.

## Every session

1. Read `handoff.md`, the index (`../2026-12-23-attention-screen.md`), then your section and the parts of the spec it covers.
2. Do only the section under **Next step**, tests first.
3. Run the section's checks. Run independent test files, the typecheck and lint at the same time in one call.
4. Have the section's commits reviewed: the diff, the spec, the section file and the Global Constraints; P1 and P2 only, with file and line. Verify each finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left.
5. Commit without trailers. Never push, bump the version or upload.
6. Update and commit `handoff.md`. Log commits in Taskflow and TSK-65.
7. Chain on, unless you stopped at a gate, then close this session:

   ```bash
   taskflow-cli agent run claude --model opus --label "Attention · S<N>" \
     --prompt "Continue TSK-65. Follow docs/superpowers/plans/2026-12-23-attention-screen/chain.md: read handoff.md and do only the section under Next step."
   ```

## Review

Make a `mktemp -d` folder (`$ART`) with `section.diff` (`git diff <last reviewed commit>..HEAD -- packages scripts electron`) and `prompt.md`. The prompt names the diff, the spec, the section file and the Global Constraints, says that settled decisions are not up for debate, forbids edits, commits, network calls and other agents, and asks for the report as the answer. Run this as a background command:

```bash
read -r MODEL EFFORT MODE < <(python3 -I -c 'import json,pathlib; a=json.loads((pathlib.Path.home()/".config/taskflow/settings.json").read_text())["antigravity"]; print(a["defaultModel"],a["defaultEffort"],a["mode"])')
agy --model "$MODEL" --effort "$EFFORT" --mode "$MODE" --dangerously-skip-permissions --add-dir "$ART" \
  -p "Read $ART/prompt.md and do exactly what it says." > "$ART/report.md" 2> "$ART/log" < /dev/null
```

An empty report means the run failed. These defaults allow edits, so check `git status` and `git log` afterwards.

## Gates: stop and tell the owner

- The reviewer can't run.
- Something needs a spec change, or a check fails for reasons outside the section.
- End of Section 4: the owner tries it.
