# Section 4: Taskflow re-sync

Repo: `~/Projects/taskflow`. Starts after `main/` is pushed (Section 3 Task 1).

- [ ] `bun scripts/sync-pen-icons.ts --from ~/Projects/BearingKind/main` (explicit `--from`: `BEARINGKIND_ROOT` would otherwise override the default). `git diff --stat` touches only `packages/ui/src/components/pen-icons/sources.generated.ts`; changed entries = exactly the Taskflow ids in the change list; its sha256 equals the Taskflow record in `reviews/gate2-outputs.json` (checked before push too, Section 3 Task 1).
- [ ] `bun scripts/sync-pen-icons.ts --from ~/Projects/BearingKind/main --check`; `bun test packages/ui/src/components/pen-icons/PenIcon.test.tsx`, then `filled-states.test.tsx`, then `no-lucide.test.ts` (one file at a time); typecheck and lint for `packages/ui`.
- [ ] Commit `fix(ui): resync Pen icons fitted to the icons they replace`. Don't push.
- [ ] Update Taskflow project memory `project_pen_icon_fit_status.md` with the outcome; stop the chain and notify the owner.
