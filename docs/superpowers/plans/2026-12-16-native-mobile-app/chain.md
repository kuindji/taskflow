# Chain protocol: native mobile app (TSK-11 Stage 3)

One section per fresh session, so each keeps a small context. The chain runs in T3 Code threads. Sol (`gpt-6.2-sol`, Codex CLI) only reviews.

## Implementers (owner, 2026-12-16)

Three implementers: Claude Opus, Claude Sonnet and Neon (Antigravity `gemini-4-neon`). Each section names who implements it. Launch the next section's thread with that implementer's `modelSelection`.

| Section | Implementer | `modelSelection` | Why |
|---|---|---|---|
| 1 Mobile core | Opus | `{ instanceId: "claudeAgent", model: "claude-opus-5-5" }` | client concurrency (handshake deadline, retry, lifecycle) |
| 2 Backend | Sonnet | `{ instanceId: "claudeAgent", model: "claude-sonnet-5-5" }` | well-bounded backend tasks with tests |
| 3 Expo scaffold (gate) | Opus | as Section 1 | toolchain judgement and the gate call |
| 4 Connection | Opus | as Section 1 | generations, gated transport, switching |
| 5 Sidebar | Neon | `{ instanceId: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } }` | pure model plus UI to an approved preview |
| 6 Sessions | Sonnet | as Section 2 | |
| 7 Alerts and release | Opus | as Section 1 | device checks and the final review |

The owner may change this; follow the latest note in `handoff.md`.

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
5. **Chain on (owner, 2026-12-16: "Use chained sessions").** Unless you stopped at a gate below, start the next section as a new T3 thread on this worktree and end your turn:
   - `t3_thread_launch`
   - `workspaceStrategy: { type: "existing_worktree", worktreePath: "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan" }`
   - `modelSelection` from the table above, and `runtimeMode: "full-access"`
   - title `TSK-11 · S<N> <name>`
   - message: `Continue TSK-11 Stage 3 (native mobile app). Follow docs/superpowers/plans/2026-12-16-native-mobile-app/chain.md: read handoff.md and do only the step under Next step.`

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
