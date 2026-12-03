# Section 4: Taskflow re-sync

Repo: `~/Projects/taskflow`. Starts after `main/` is pushed (Section 3 Task 1).

- [ ] `bun scripts/sync-pen-icons.ts` (default `--from` is `~/Projects/BearingKind/main`, now pushed). `git diff --stat` touches only `packages/ui/src/components/pen-icons/sources.generated.ts`; changed entries = exactly the Taskflow ids in the change list; identical to what Section 2 synced from `bk-after`.
- [ ] `bun scripts/sync-pen-icons.ts --check`; `bun test packages/ui/src/components/pen-icons/PenIcon.test.tsx`, then `filled-states.test.tsx`, then `no-lucide.test.ts` (one file at a time); typecheck and lint for `packages/ui`.
- [ ] Commit `fix(ui): resync Pen icons fitted to the icons they replace`. Don't push.
- [ ] Update Taskflow project memory `project_pen_icon_fit_status.md` with the outcome; stop the chain and notify the owner.
