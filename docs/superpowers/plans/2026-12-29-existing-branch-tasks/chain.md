# Chain protocol: tasks from existing branches (TSK-113)

One plan section per fresh Claude session. The session implements it itself, Codex or Neon reviews it (owner's decision, 2026-12-29). Every session follows this file.

## Every session

1. Read `~/.agents/ANNOUNCEMENTS.md`, `handoff.md` (its **Next step** is your job), the index `../2026-12-29-existing-branch-tasks.md`, the design `../../specs/2026-12-29-existing-branch-tasks-design.md` and your section file. Nothing else of the plan.
2. Do that one section, on `main`, in this working tree. Tests first, as the section says. Other agents may work here too: stage and commit your own files by path, never `git add -A`, `git commit -a`, `git stash`, `git reset` or `git checkout -- .`. No Co-Authored-By. Don't push.
3. If a step is wrong against the real code, make the smallest change that keeps its intent and note it under "Deviations" in `handoff.md`. If it would change the design, stop the chain.
4. Get the section reviewed, below.
5. Update `handoff.md` (status row, facts the next section needs, deviations, base of the next section, **Next step**), commit it, and log each commit: `/Applications/TaskTray.app/Contents/Helpers/task-tray log add TSK-113 --type commit "<hash> <message>"` (outside the sandbox). Set the TaskTray handoff to one or two sentences.
6. Start the next session and close this one:

```bash
taskflow-cli agent run claude --project de0312e5-c740-448a-8648-aca09e27700d \
  --label "TSK-113 · section <N>" \
  --prompt "Continue TSK-113. Follow docs/superpowers/plans/2026-12-29-existing-branch-tasks/chain.md exactly: read handoff.md and do the section named under Next step. Nobody is at the keyboard: don't ask questions."
taskflow-cli session close
```

Model, effort and permissions come from the owner's settings: don't pass them.

## Safety

This work deletes branches, worktrees and files. Every test and every try-out uses its own temporary repository with a bare repository as `origin`. Never run the new delete, fetch or setup code against this repository, another project of the owner, or a real remote. Never start a dev instance on the owner's data: use the sandbox recipe in the project memory "Dev backend sandbox".

## Load

The Mac is often overloaded (`uptime`). While working, run only the test files you touch. Run whole test folders, typecheck and lint once per section, on `ubuntu-desktop` or `ikpro` if the repo can be tested there: use your own fresh clone in a temporary folder, with your commits brought over as a git bundle, and delete it afterwards. Tests that need macOS stay here. If a run on the other machine fails, check on the Mac whether that test also fails here before you call it a bug.

## Review

Use the `agent-review` skill, in the background, from your own session, never as a Taskflow tab. Choose between Codex and Neon by `taskflow-cli agent limits`, to balance their use, unless the announcements say otherwise. Commit first. The brief has the section file, the design, `git diff <base>..HEAD` limited to your files, and level 1. The base is the hash in `handoff.md`.

- Sections 2, 3 and 6: tell the reviewer that the plan's fixes after its third review round were never reviewed (`git show e60daed2`), and ask for a check of how the code does them.
- Verify every finding yourself, with a failing test where practical.
- Fix confirmed ones in new commits. Review again only if a blocking one was confirmed. After three rounds that end in `Changes required`, stop the chain.
- Note the reviewer and the verdict in `handoff.md`.

## Stop the chain

Don't start a next session. Write the reason under **Next step**, run `taskflow-cli notify "TSK-113: <why>"`, and leave your session open, when:

- the design would have to change, or only the owner can decide something;
- tests or typecheck fail and the section can't fix that;
- the review reached its limit;
- section 6 is done. Then TSK-113 goes to In review, not Done.
