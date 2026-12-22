# Chain protocol: provider limits and main tabs

One section per fresh Taskflow session, so each keeps a small context (owner, 2026-12-22).

- **Implementer:** Claude Opus, for every section. The session writes the code itself.
- **Reviewer:** Sol (`gpt-6.2-sol`, Codex CLI) or Neon (`gemini-4-neon-high`, `agy`). Default: Sol for Sections 1, 3 and 5, Neon for 2 and 4. If one is out of quota or fails, use the other and note it in the handoff.
- **The chain runs in CLI or SDK sessions.** From an SDK session it needs a Taskflow build with TSK-47 (`3086da45` and its follow-up fixes); check with `taskflow-cli agent list`. If that is refused, stop and tell the owner. Don't work around it with the token in the port file.

## Every session

1. Read `handoff.md`, then the index (`../2026-12-22-provider-limits-and-main-tabs.md`), then your section. Read only the parts of the spec your section covers.
2. Do only the section under **Next step** in the handoff. Record `git rev-parse HEAD` and `git status --short` before any edit.
3. The chain works in the Taskflow task's worktree, `.worktrees/main-tabs-and-usage-limits`, on branch `task/main-tabs-and-usage-limits` (since 2026-12-22; where the plan says "work on `main`", read this branch). Merging to `main` is the owner's call. Stage by file name, never `git add -A`, and never commit, revert or format changes you didn't make. If one of your files already has someone else's changes, stop at the gate below.
4. Run the section's checks. If a check fails because of someone else's uncommitted work, say so in the handoff and show that your files pass.
5. Review your own commits (below). Verify every finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left. Eight rounds is the ceiling; then stop and report.
6. Commit as the section says, without `Co-Authored-By` or other trailers. Never push, bump the version or upload to TestFlight.
7. Update `handoff.md` (status, commits, facts, deviations, **Next step**) and commit it. Log the commits in TaskTray: TSK-32 for Sections 1, 2 and 4, TSK-33 for Section 3.
8. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --model opus \
     --label "Limits + tabs · S<N>" \
     --prompt "Continue TSK-32/TSK-33. Follow docs/superpowers/plans/2026-12-22-provider-limits-and-main-tabs/chain.md: read handoff.md and do only the section under Next step."
   ```

   Effort and permissions come from the owner's Settings, so don't pass them (owner, 2026-12-22).

   Check that it returned a session, then `taskflow-cli session close`.

## Review

Put the diff of your own commits, the prompt and the reports in a `mktemp -d` folder. The prompt names the diff file, the spec, the section file and the Global Constraints, asks for P1/P2 problems with file and line, says the plan's decisions are not up for debate, and forbids edits, network calls and running agent CLIs. Run it in the background.

```bash
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
agy -p "$(cat "$ART/prompt.md")" --model gemini-4-neon-high --mode plan --dangerously-skip-permissions --add-dir "$ART" > "$ART/report.md" 2> "$ART/log"
```

- Don't pass an effort flag to either. An empty report means the run failed, not that the code is clean.
- After a Neon run, compare `git status --short` with before: plan mode should leave the tree alone.
- Check reviewer claims that an Apple API doesn't exist against the SDK headers.

## Gates: stop, write it in the handoff, tell the owner, don't chain

- **Section 3:** `HomeSplit.tsx`, `RootNavigator.tsx`, `SidebarScreen.tsx` or `pen-icons.generated.ts` still has another session's uncommitted changes.
- Something needs a spec change, or a check fails for reasons outside the section.
- **End of Section 5:** the owner tries it. Version bump, push and TestFlight are theirs to ask for.
