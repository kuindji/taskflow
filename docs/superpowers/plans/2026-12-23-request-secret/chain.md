# Chain protocol

One section per fresh Taskflow session, once the owner has approved the plan and said who implements.

Each session:
1. Read `handoff.md`, then the plan index, then only your section's file and the parts of the spec it covers. Work in this worktree and branch. No new branches, no push, no merge.
2. Implement the section task by task, test first, one commit per task. Stage files by name. No co-author lines. Leave `bun.lock` alone.
3. Run the tests of the packages you touched, typecheck, and lint with the config copy. Run independent suites in parallel.
4. Review: `codex exec -m gpt-6.2-sol -s read-only` in the background, with a prompt that names the section file, the spec and the section's commit range. Verify each finding in the code, fix the real ones, and repeat until a round finds nothing that matters.
5. Update `handoff.md` (status, commits, facts, differences from the plan, next step) and commit it. If the work showed that a later section is wrong, fix that section's file too. If that change is large, the next session is a plan review instead of the next section.
6. Log commits and edited files with `taskflow-cli log`, and update TaskTray TSK-67's log and handoff.
7. Clean up your scratch folders, sandbox backends, test chats, simulators and review files. Only delete what you created. Keep `/private/tmp/tsk67-t3code` until Section 6.
8. Start the next session, then close yourself:
   `taskflow-cli agent run claude --task 4d576adb-4b19-4367-8932-a3a3c1873b20 --label "TSK-67 Section N" --prompt "Continue TSK-67 in this worktree: do Section N. Follow docs/superpowers/plans/2026-12-23-request-secret/chain.md."`
   `taskflow-cli session close`
   Don't pass model, effort or permission flags.

Stop the chain and tell the owner, without starting the next session, when:
- something needs a decision that changes what the owner approved;
- a check keeps failing and you can't find out why;
- Section 6 is done.
