# Chain protocol: Pen icon fit

Same protocol as [`../2026-12-02-pen-icons/chain.md`](../2026-12-02-pen-icons/chain.md) (every-session steps, plan review steps, review commands, triage files), with these differences:

- Round rule (owner, 2026-12-03, replaces the inherited cap of 3): no cap. A round with a confirmed blocker → next step is the next round. A round with no confirmed blocker → fold its majors/minors, next step "Implement Section 1".

- Paths: this folder, plan index `../2026-12-03-pen-icon-fit.md`, reviews in `reviews/`.
- Labels and notify texts say "Pen fit" instead of "TSK-7". No TaskTray task: skip `task-tray log` calls.
- Next-session command:

```bash
taskflow-cli agent run claude --model opus --effort high --permission-mode bypassPermissions \
  --label "Pen fit · <next step short name>" \
  --prompt "Continue the Pen icon fit. Follow docs/superpowers/plans/2026-12-03-pen-icon-fit/chain.md exactly: read handoff.md and do the step named under Next step."
taskflow-cli session close
```

- Every section is implemented by the Opus session itself (visual, iterative work).
- Section reviews: Section 1 is a BearingKind `main/` diff (Mode B with a diff file, as in the TSK-7 chain); Section 2 has no code review (captures only, nothing committed); Section 3's product-clone commits are generated files only: no Codex review, the diff-vs-`bk-after` comparison is the check; Section 4 is a Taskflow diff (Mode A, `--base`).
- Owner gates: end of Section 1 (fitted set), end of Section 2 (captures, before any push). Nothing in BearingKind is pushed before gate 2.
- Next steps in order: Plan review rounds → Implement Section 1 (owner gate 1) → Implement Section 2 (owner gate 2) → Implement Section 3 → Implement Section 4 → stop and notify the owner.
