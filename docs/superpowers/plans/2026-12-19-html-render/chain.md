# Chain protocol: live pages in chat

One step per fresh session, so each keeps a small context. The chain runs as T3 Code threads on this worktree. Sol (`gpt-6.2-sol`, Codex CLI) only reviews.

## Implementers (owner, 2026-12-19)

| Step | Implementer | `modelSelection` |
|---|---|---|
| Plan review rounds | Opus (AGY first, see below) | AGY: `{ instanceId: "antigravity", model: "claude-opus-5-5", options: { thought_level: "high" } }`; fallback Claude: `{ instanceId: "claudeAgent", model: "claude-opus-5-5" }` |
| Sections 1–5, Section 6 Tasks 6.1–6.3, review fixes | Neon | `{ instanceId: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } }` |
| Section 6 Task 6.4, Section 7 | Opus (AGY first) | as plan review |

**Opus route (owner, 2026-12-19, this plan only):** launch every Opus step through AGY while AGY's usage bucket has anything left. When an AGY launch or run fails for usage or quota, relaunch that step with the Claude selection, note it in `handoff.md`, and keep using Claude for later Opus steps. AGY's Opus tops out at `thought_level: high`.

Neon gets strict guidance: do only the section's tasks, make no design decisions, stop and write the question in `handoff.md` when the plan doesn't decide something. The owner may change this table; follow the latest note in `handoff.md`.

## Every session

1. Read `handoff.md`, then the index (`../2026-12-19-html-render.md`: Global Constraints, Shared Interfaces, Review Focus), then your section. Read the spec only for the parts your section cites.
2. Do only the step under **Next step**.
3. Record the base commit (`git rev-parse HEAD`) before any edit.
4. Before handing off:
   - Run the section's tests, `bun run typecheck`, lint (config copy), and `bun fmt <changed files>`.
   - **Sol review (Mode A),** in the background:

     ```bash
     R=docs/superpowers/plans/2026-12-19-html-render/reviews
     codex exec review --base <base> -m gpt-6.2-sol -c sandbox_mode=read-only > "$R/s<N>-review-<k>.md" 2> "$R/s<N>-review-<k>.log"
     ```

     Other sessions commit on this branch too. If `--base` would include their commits, use Mode B from chat-media `handoff.md` (a diff of your own commits, `codex exec` with `--add-dir`).
   - Verify every finding yourself in `$R/s<N>-triage.md`. Fix confirmed findings test-first.
   - **Round limit:** stop when the review is clean or only minor findings remain. Round 8 is the ceiling unless a confirmed P0/P1 is still open.
   - Commit with no `Co-Authored-By` or other trailers. Never push.
   - Update `handoff.md` (status row, commits, facts, deviations, **Next step**) and commit it.
5. **Chain on**, unless you stopped at a gate: start the next step as a new T3 thread on this worktree, then end your turn.
   - `t3_thread_launch`
   - `workspaceStrategy: { type: "existing_worktree", worktreePath: "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan" }`
   - `modelSelection` from the table above
   - `runtimeMode: "full-access"`
   - title `HTML render · <step>`
   - message: `Continue the html_render feature. Follow docs/superpowers/plans/2026-12-19-html-render/chain.md: read handoff.md and do only the step under Next step.`

## Gates where the chain stops for the owner

- **Plan approval:** after the plan review reaches zero confirmed blockers and majors.
- **Section 3, Task 3.5:** an agent still can't use the tools after the fallback (SDK transport, and both HTTP and stdio for ACP agents).
- **Section 7, Task 7.3:** the owner tries it and decides on TestFlight.
- **Anything** that needs a spec change, or a check that fails for reasons outside the section.

## Plan review

```bash
R=docs/superpowers/plans/2026-12-19-html-render/reviews
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" -o "$R/plan-round-N.md" - < "$R/plan-round-N-prompt.md" > "$R/plan-round-N.log" 2>&1
```

- The prompt names the spec, the index and the section files, says t3code is at the scratchpad path in `handoff.md`, and asks for blockers, majors and minors with file and line.
- Verify each finding against the code.
- Write `reviews/plan-round-N-triage.md` and fold confirmed fixes into the section files.
- Repeat until no confirmed blocker or major remains.
