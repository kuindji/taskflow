# Chain protocol: chat names and history

One section per fresh Taskflow session, so each keeps a small context. The same way of working as the limits and tabs chain (owner, 2026-12-22).

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** Sol (`gpt-6.2-sol`, Codex CLI).
- **Where:** this task's worktree, branch `task/chat-history-feature-overview`. Never `cd` to the main checkout. Never use bare `git stash`.

## Every session

1. Read `handoff.md`, the index (`../2026-12-22-chat-names-and-history.md`), then your section. Read the parts of the spec it covers.
2. Do only the section under **Next step**. Section 1 is the largest; it may be split after 1.3, with the rest as the next session.
3. Line numbers in the plan are from `e8c63d42` and drift. Go by the names.
4. Run the section's checks.
5. Review your commits (below). Verify every finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left. Eight rounds is the ceiling; then stop and report.
6. Commit as the section says, without `Co-Authored-By` or other trailers. Never push, bump the version or upload.
7. Update `handoff.md` (status, commits, facts, deviations, **Next step**) and commit it. Log commits in Taskflow (`taskflow-cli log commit`) and TaskTray (TSK-29).
8. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --model opus \
     --label "Chat history · S<N>" \
     --prompt "Continue TSK-29. Follow docs/superpowers/plans/2026-12-22-chat-names-and-history/chain.md: read handoff.md and do only the section under Next step."
   ```

   Effort and permissions come from the owner's Settings, so don't pass them. Check that it returned a session, then `taskflow-cli session close`.

## Review

Put the diff of your commits, the prompt and the report in a `mktemp -d` folder. The prompt names the diff file, the spec, the section file and the Global Constraints, asks for P1/P2 problems with file and line, says the plan's decisions are not up for debate, and forbids edits, network calls and running agent CLIs. Run it in the background, without an effort flag. An empty report means the run failed.

```bash
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
```

## Gates: stop, write it in the handoff, tell the owner, don't chain

- **Task 2.2:** Claude's `--settings` hooks replace the user's own.
- **Section 4:** TSK-32/33 is not in `main` yet.
- Something needs a spec change, or a check fails for reasons outside the section.
- **End of Section 5:** the owner tries it.
