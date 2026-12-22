# Chain protocol

One section per fresh Taskflow session, all in this worktree and branch (owner, 2026-12-22).

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** Sol (`gpt-6.2-sol`, Codex CLI), after every section.

1. Read `handoff.md`, the plan index, then only your section and the spec parts it covers.
2. Do only the section under **Next step**. Check `git status --short` first; stop if someone else's changes are in your files.
3. Implement test-first and commit as the section says. No `Co-Authored-By` lines. Never push.
4. Review your section's commits with Codex (below). Verify each finding against the code, fix confirmed ones with a failing test first, and repeat until no confirmed P1 or P2 remains; after five rounds, stop and report.
5. Update `handoff.md` (status, commits, deviations, **Next step**), commit it, and log commits in Taskflow and TSK-34.
6. Chain on, then close this session:

   ```bash
   taskflow-cli agent run claude --model opus --label "Slash commands · S<N>" \
     --prompt "Continue TSK-34. Follow docs/superpowers/plans/2026-12-22-sdk-slash-commands/chain.md: read handoff.md and do only the section under Next step."
   taskflow-cli session close
   ```

   Effort and permissions come from the owner's Settings, so don't pass them. Check that a session came back before closing.

## Review

Put the diff, prompt and report in a `mktemp -d` folder. The prompt names the diff, spec, section and Global Constraints, asks for P1/P2 problems with file and line, and forbids edits, network calls and running agent CLIs. Run in the background:

```bash
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
```

An empty report means the run failed.

## Stop and tell the owner when

- a spec change is needed, or Codex behaves differently from the order recorded in Section 2
- a check fails for reasons outside the section
- Section 5 is done
