# Chain protocol: mobile terminal

One section per fresh Taskflow session, so each keeps a small context.

- **Implementer:** Claude Opus, for every section. The session writes the code itself.
- **Reviewer:** Neon (`gemini-4-neon-high`, Antigravity CLI `agy`).
- **Where:** this task's worktree, branch `task/terminal-session-management`. Never `cd` to the main checkout. Never use bare `git stash`.

## Every session

1. Read `handoff.md`, the index (`../2026-12-23-mobile-terminal.md`), your section, and the parts of the spec it covers.
2. Do only the section under **Next step**. Go by names; line numbers drift.
3. Run the section's checks. Run independent test files in parallel.
4. Review your commits (below). Verify each finding against the code, fix confirmed ones with a failing test first, and repeat until no P1 or P2 is left. Eight rounds is the ceiling; then stop and report.
5. Commit as the section says, without `Co-Authored-By` or other trailers. Never push, bump the version or upload.
6. Update `handoff.md` (status, commits, facts, deviations, **Next step**) and commit it. Log commits in Taskflow (`taskflow-cli log commit`) and TaskTray (TSK-40).
7. Shut down simulators, delete build products. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --model opus --label "Mobile terminal · S<N>" \
     --prompt "Continue TSK-40. Follow docs/superpowers/plans/2026-12-23-mobile-terminal/chain.md: read handoff.md and do only the section under Next step."
   ```

   Don't pass effort or permissions. Check that it returned a session, then `taskflow-cli session close`.

## Commands

- **Backend suite and typecheck, about a minute:** `docs/superpowers/plans/2026-12-22-chat-names-and-history/run-backend-tests.sh` from the repo root.
- **UI and mobile tests:** one file per `bun test` process; `mock.module` leaks between files.
- **Lint:** oxlint ignores everything under `.worktrees/`. Lint with a copy of `.oxlintrc.json` without the `**/.worktrees/` ignore.
- **t3code source:**

  ```bash
  D=$(mktemp -d); git clone -q --depth 1 --filter=blob:none --sparse https://github.com/pingdotgg/t3code "$D/t3"
  git -C "$D/t3" fetch -q --depth 1 origin 9b5a8d8c6ef00f06512358235f32dc091738a057
  git -C "$D/t3" sparse-checkout set apps/mobile/modules/t3-terminal apps/mobile/src/features/terminal packages/client-runtime/src
  git -C "$D/t3" checkout -q 9b5a8d8c6ef00f06512358235f32dc091738a057
  ```

## Review

Put the diff of your own commits, the prompt and the reports in a `mktemp -d` folder. The prompt names the diff, the spec, the section, the Global Constraints and the accepted limits in `handoff.md`. It asks for P1/P2 problems with file and line, says the plan's decisions are not up for debate, and forbids edits, network calls and running agent CLIs. Run it in the background.

```bash
agy -p "$(cat "$ART/prompt.md")" --model gemini-4-neon-high --mode plan --dangerously-skip-permissions --add-dir "$ART" > "$ART/report.md" 2> "$ART/log"
```

- Don't pass an effort flag. An empty report means the run failed, not that the code is clean.
- Record `git status --short` and `git rev-parse HEAD` before each run and compare after: the reviewer must leave the tree alone.
- Check claims that an Apple API doesn't exist against the SDK headers.
- If Neon is out of quota or keeps failing, use Sol and note it in the handoff:

  ```bash
  codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
  ```

## Gates: stop, write it in the handoff, tell the owner, don't chain

- **Section 1**, if the native view fails its checks. The web view fallback is the owner's call.
- Something needs a spec change, or a check fails for reasons outside the section.
- A physical device is locked and the section's check needs it.
- **End of Section 6:** the owner tries it.
