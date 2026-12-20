# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

**GATE — Section 1 theme mapping needs an explicit decision.** Resolve the question below in `s1-shared.md`, then resume Section 1 (Sol 6.1), per `chain.md`. No implementation has started; do not chain to Section 2.

The owner gave the go on 2026-12-20 and named Sol and Neon as implementers (table in `chain.md`). Both plan-approval decisions were confirmed with the plan's defaults: the page CSP with fetch directives (now in the spec's Anti-goals and the index) and Escape needing only frame focus.

### Section 1 gate (2026-12-20)

- Base before edits: `713e380e1c221e850ab01e9cf2343145a504f28b`.
- `s1-shared.md`'s `htmlRenderThemeFromCssVariables` contract says the `-surface` / `--code-background` values are "derived as t3code derives them". At the pinned source, `packages/shared/src/htmlRender.ts:255-271` instead reads `accentSurface`, `accentSurfaceForeground`, `errorSurface`, `warningSurface`, `codeBackground`, and `codeForeground` directly from `ThemeColors`. `themePalettes.ts` supplies literal palette values, not derivation formulas. Taskflow's `packages/shared/src/types/theme.ts` `CssVariables` has no corresponding surface/code tokens, and `themes/derive.ts` does not derive them.
- **Question:** Which existing Taskflow tokens, or exact derivation formulas, should supply `--accent-surface`, `--accent-surface-foreground`, `--destructive-surface`, `--warning-surface`, `--code-background`, and `--code-foreground`? Specify these mappings in the plan so the implementer can follow it without making a design decision.
- Stopped under `chain.md`'s strict implementer rule. Only this handoff changed; implementation tests, typecheck, and code review were not run because implementation has not started.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec | done, owner-approved 2026-12-19 | c15ba37b, 123b2f32 |
| – | Plan | written 2026-12-19 | 56103545, bc8ed101 |
| – | Plan review | done 2026-12-19 (5 rounds, all folded); owner go 2026-12-20 | – |
| 1 | Shared contracts and page assets | gated before implementation: theme mapping question above | – |
| 2 | Backend render store, publish, serving | – | – |
| 3 | MCP endpoint, drivers, live check (gate) | – | – |
| 4 | Headless Chrome, preview, measurement | – | – |
| 5 | Desktop | – | – |
| 6 | Phone and iPad (6.4 by Opus) | – | – |
| 7 | Verification and final review (Opus) | – | – |

## Facts for every section

- **Worktree is shared** with other sessions on `task/mobile-companion-app-plan`. Stage by explicit path. Never `git add -A`, stash, reset, `checkout .`, rebase, amend others' commits, or push. No commit trailers. The owner said not to merge the branch.
- **t3code clone** at `6e8a3394`, for read-only use: `/private/tmp/claude-501/-Users-kuindji-Projects-taskflow--worktrees-mobile-companion-app-plan/b364bfd8-5beb-4e65-8eda-098f3816e2d6/scratchpad/t3code`. If it's gone: `git clone --depth 1 https://github.com/pingdotgg/t3code` into your scratchpad and check that `git log -1` is `6e8a3394` (else `git fetch --depth 1 origin 6e8a3394 && git checkout 6e8a3394`).
- **Tests:**
  - UI and mobile tests run from the repo root, one file per `bun test` run (`mock.module` leaks).
  - Backend: `bun test <file>`.
  - **Lint:** `.oxlintrc.json` ignores `**/.worktrees/`, so plain `bun run lint` / `bunx oxlint` checks nothing here. Use a copy, keeping oxlint's exit status: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.hr.json && { bunx oxlint -c .oxlintrc.hr.json <files>; rc=$?; rm -f .oxlintrc.hr.json; (exit $rc); }`.
  - Format: `bun fmt <your files>` only.
- **Dev backend sandbox:** real `HOME` (so agent CLIs stay logged in) plus `TASKFLOW_CONFIG_DIR=<scratch>` plus `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`; seed over the WS API. Never a fake `HOME`.
- **Simulator and device recipes:** `../2026-12-16-native-mobile-app/handoff.md` (Sections 3–7 facts) and chat-media `../2026-12-18-chat-media/handoff.md` (Section 8 and 11 facts).
- **TSK-20 media plumbing this builds on:** `../2026-12-18-chat-media/handoff.md` → "Facts from Sections 1–2".

## Facts from sections

(none yet)
