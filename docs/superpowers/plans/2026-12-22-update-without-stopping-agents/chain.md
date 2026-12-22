# Chain protocol

The owner approved the plan on 2026-12-22: Claude implements, Sol (gpt-6.2-sol through the `codex-review` skill) reviews, one section per fresh Taskflow session.

Each session:
1. Read `handoff.md`, then the plan index, then only your section's file and the parts of the spec it covers. Work in this worktree and branch. No new branches, no push, no merge.
2. Implement the section task by task, test first, one commit per task. Stage files by name. No co-author lines.
3. Run the tests of the packages you touched, typecheck, and lint with the config copy (see `handoff.md`). Run independent suites in parallel.
4. Review: `codex exec -m gpt-6.2-sol -s read-only` in the background, with a prompt that names the section file, the spec and the section's commit range. Verify each finding in the code, fix the real ones, and repeat until a round finds nothing that matters. Section 1 has no code, so it needs no review.
5. Update `handoff.md` (status, commits, facts, differences from the plan, next step) and commit it. If the work showed that a later section is wrong, fix that section's file too. If that change is large, the next session is a plan review instead of the next section.
6. Log commits and edited files with `taskflow-cli log`, and update TaskTray TSK-23's log and handoff.
7. Clean up your scratch folders, sandbox backends, test chats and review files. Only delete what you created.
8. Start the next session, then close yourself:
   `taskflow-cli agent run claude --task 9d8baef9-0e07-4e17-8ef0-0c372706f3c5 --label "TSK-23 Section N" --prompt "Continue TSK-23 in this worktree: do Section N. Follow docs/superpowers/plans/2026-12-22-update-without-stopping-agents/chain.md."`
   `taskflow-cli session close`
   Don't pass model, effort or permission flags.

Stop the chain and tell the owner, without starting the next session, when:
- Section 1 shows that 8–15 chats can't be resumed reliably, or that stopping them can't fit a sensible limit;
- something needs a decision that changes what the owner approved;
- a check keeps failing and you can't find out why;
- Section 7 is done up to the owner's own step (7.8).

Safety: use a sandboxed backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`), never the owner's data or running app. Never bring an app to the front. The owner's agents run on the same machine: check free memory before starting many chats.
