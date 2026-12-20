# Chain protocol: live pages in chat

One step per fresh session, so each keeps a small context. The chain runs as T3 Code threads on this worktree. Reviews are by Sol 6.2 (`gpt-6.2-sol`, Codex CLI).

## Implementers (owner, 2026-12-20)

The owner named Sol and Neon as implementers. Sol 6.1 takes the shared contracts and the backend, Neon the two clients. Device steps and the final verification stay on Opus (owner, 2026-12-19).

| Step | Implementer | `modelSelection` |
|---|---|---|
| Sections 1–4, and fixes for their reviews | Sol 6.1 | `{ instanceId: "codex", model: "gpt-6.1-sol", options: { reasoningEffort: "high" } }` |
| Section 5, Section 6 Tasks 6.1–6.3, and fixes for their reviews | Neon | `{ instanceId: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } }` |
| Section 6 Task 6.4, Section 7 | Opus (Claude) | `{ instanceId: "claudeAgent", model: "claude-opus-5-5" }` |

Pass `reasoningEffort: "high"` for Sol 6.1 every time: T3's default for it is `low`.

**Strict guidance for Sol 6.1 and Neon:** do only the section's tasks, follow the plan's code and names exactly, and make no design decisions. When the plan doesn't decide something, stop and write the question in `handoff.md` (it becomes a gate). The reviewer is always Sol 6.2, which is a different model from the implementer even for Sections 1–4. The owner may change this table; follow the latest note in `handoff.md`.

**History:** plan review rounds 1–2 were by Sol 6.2 and rounds 3–5 by Neon, with Opus verifying every finding. Opus steps run on Claude, not through AGY (AGY's Opus limits are too low).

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
