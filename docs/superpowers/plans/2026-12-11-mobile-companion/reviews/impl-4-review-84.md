A targeted replay reproduced search results being attributed to the wrong file after restart. Backend typechecking and all 18 ACP protocol tests passed; the read-only sandbox blocked tests that require file writes.

Full review comments:

- [P2] Preserve grep file headers across split ACP chunks — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2895-2903
  When a grouped grep result starts a new file and the next match’s `Line N:` prefix is split across chunks, this code clears the pending file header before it can recognize the prefix. An in-memory ACP replay restored a match from `src/b.ts` under `src/a.ts` after a restart; uninterrupted completion put it under the correct file. Keep the header until the continuation is identifiable so the [streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) preserves the match’s path.

- [P3] Load the Taskflow skill only once in OpenCode SDK sessions — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1649-1649
  The SDK launch path already embeds the Taskflow skill in `ctx.systemPrompt`, so passing `ctx.skillPath` alongside the generated prompt file adds the same instructions again. That consumes about 1.1 KB of extra model context before path expansion on every OpenCode SDK launch. Load the skill once, as the [CLI launch path](packages/backend/src/services/internal-agent-skill.ts#L261-L267) already does.
