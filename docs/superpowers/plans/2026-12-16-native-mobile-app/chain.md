# Chain protocol: native mobile app (TSK-11 Stage 3)

One section per fresh session, so each keeps a small context. Claude implements. Sol (`gpt-6.2-sol`, Codex CLI) only reviews. The chain runs in T3 Code threads.

## Every session

1. Read `handoff.md`, then `index.md` (Global Constraints, Shared Interfaces), then your section file. Read the spec only for the parts your section cites.
2. Do only the step under **Next step**.
3. Record the base commit (`git rev-parse HEAD`) before any edit.
4. Before handing off:
   - Run the section's tests, `bun run typecheck`, `bun run lint`, and `bun fmt <changed files>`.
   - **Review with Sol (Mode A),** in the background:

     ```bash
     R=docs/superpowers/plans/2026-12-16-native-mobile-app/reviews
     codex exec review --base <base> -m gpt-6.2-sol -c sandbox_mode=read-only > "$R/s<N>-review-<k>.md" 2> "$R/s<N>-review-<k>.log"
     ```

     Verify every finding yourself in `$R/s<N>-triage.md`, then fix confirmed findings test-first.
   - **Round limit:** stop once the review is clean, or only minor findings remain. Round 8 is a ceiling unless a confirmed P0/P1 is still open.
   - Commit with no `Co-Authored-By` or other trailers. Never push.
   - Update `handoff.md` (status row, commits, facts, deviations, **Next step**) and commit it.
   - Log in TaskTray: `task-tray log add TSK-11 --type info "..."`.
5. **Ask the owner before chaining.** When approved, start the next section as a new T3 thread on this worktree:
   - `t3_thread_launch`
   - `workspaceStrategy: { type: "existing_worktree", worktreePath: "<this worktree>" }`
   - title `TSK-11 · S<N> <name>`
   - a message pointing at this file and `handoff.md`

## Gates where the chain stops for the owner

- **Plan approval:** after the plan review reaches zero confirmed blockers and majors.
- **Section 3 (toolchain gate):** if the Expo app can't build under bun's isolated linker, or the native WebSocket module fails, stop with the findings. Don't switch package managers or drop to RN's WebSocket without the owner.
- **Section 7 (end):** the app is on both devices and the final review is done. The owner tries it.
- **Anything** that needs a spec change, or a check that fails for reasons outside the section.

## Plan review

```bash
R=docs/superpowers/plans/2026-12-16-native-mobile-app/reviews
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" -o "$R/plan-round-N.md" - < "$R/plan-round-N-prompt.md" > "$R/plan-round-N.log" 2>&1
```

- Verify each finding against the code.
- Write `reviews/plan-round-N-triage.md`.
- Fold confirmed fixes into the section files.
- Repeat until no confirmed blocker or major remains.
