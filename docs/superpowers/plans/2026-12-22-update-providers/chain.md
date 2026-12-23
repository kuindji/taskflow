# Chain protocol: update providers

One step per fresh Taskflow session, so each keeps a small context (owner, 2026-12-22).

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** Sol (`gpt-6.2-sol`, Codex CLI), for every section.
- All sessions run on this task, in its worktree, on branch `task/update-providers`.

## Every session

1. Read `handoff.md`, then the index (`../2026-12-22-update-providers.md`), then your section. Read only the parts of the spec your section covers.
2. Do only the step under **Next step** in the handoff. Record `git rev-parse HEAD` and `git status --short` before any edit.
3. Work test first, as the section says. Run independent test groups at the same time, in one command.
4. Review your own commits (below). Verify every finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed high or medium finding is left. Eight rounds is the ceiling; then stop and report.
5. Commit as the section says, staging by file name, without `Co-Authored-By` or other trailers. Never push, merge or bump the version.
6. Update `handoff.md` (status, commits, facts, deviations, **Next step**) and commit it. Log commits with `taskflow-cli log commit` and in TaskTray on TSK-28.
7. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --model opus \
     --label "Update providers · S<N>" \
     --prompt "Continue TSK-28. Follow docs/superpowers/plans/2026-12-22-update-providers/chain.md: read handoff.md and do only the step under Next step."
   ```

   Effort and permissions come from the owner's Settings, so don't pass them. Check that it returned a session, then `taskflow-cli session close`.

## Review

Put the diff of your own commits, the prompt and the report in a `mktemp -d` folder. The prompt names the diff file, the spec, the section file and the Global Constraints; asks for high, medium and low problems with file and line; says the plan's decisions are not up for debate; and forbids edits, installers and agent CLI update commands. Run it in the background, without an effort flag:

```bash
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
```

An empty report means the run failed, not that the code is clean.

## Gates: stop, write it in the handoff, tell the owner, don't chain

- Something needs a spec change, or a check fails for reasons outside the section.
- **Section 4:** Pi 1.x or Kimi 2.x needs more than a small fix, or needs a sign-in.
- **End of Section 5:** the owner tries it. Merge, version bump and push are theirs to ask for.
