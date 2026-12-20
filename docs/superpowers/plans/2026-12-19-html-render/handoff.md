# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

Section 1 implementation is complete; **Sol 6.2 completion review is running** (T3 delegate, round 4). Collect it, verify findings in `reviews/s1-triage.md`, fix confirmed findings, then record the verdict and chain to **Section 2** with Sol 6.1 (high reasoning). Do not start Section 2 until the review is complete.

The owner approved parser defaults on 2026-12-20: Color.js scoped to HTML rendering; invalid/missing tokens fall back to the matching token from Taskflow's default theme (`DEFAULT_THEME_ID`, currently Catppuccin Mocha, resolved with `deriveTheme`); translucent background composites over its opaque background; other translucent tokens composite over the resolved page background. Existing shared parser behaviour is preserved.

The owner gave the go on 2026-12-20 and named Sol and Neon as implementers (table in `chain.md`). Confirmed decisions:
- Page CSP with fetch directives (in the spec's Anti-goals and the index).
- Escape needing only frame focus.
- Section 1 theme mapping gate resolved (2026-12-20): Option 1 with `card + lift` — exact formulas for `--accent-surface`, `--accent-surface-foreground`, `--destructive-surface`, `--warning-surface`, `--code-background`, `--code-foreground`, and `--chart-6` are now specified in `s1-shared.md`.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec | done, owner-approved 2026-12-19 | c15ba37b, 123b2f32 |
| – | Plan | written 2026-12-19 | 56103545, bc8ed101 |
| – | Plan review | done 2026-12-19 (5 rounds, all folded); owner go 2026-12-20 | – |
| 1 | Shared contracts and page assets | implemented; completion review running | `c826c1d2`, `9dc90a02`, `be4fefab`, `991af0c9`, `1c660ea4`, `0e64a508` |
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

### Section 1

- Base: `b89b764d502c7d67268e7e40f4420280adffdaf3`.
- Added `SdkHtmlRender`, `HtmlRenderTheme`, `HtmlRenderFonts`, render media resource and key, `SdkToolCallItem.htmlRender`, `SystemInfo.media.htmlRender`, shared limits/guide constants, and reference/height/tool-name helpers.
- Desktop and mobile capability producers and providers carry `htmlRenderSupported`, including same-origin capability changes. Required media fixtures updated.
- Temporary backend placeholder: `services/media/media-access.ts:storeEntry` throws `MediaError("not-found")` for `html-render` with a `// Section 2` comment. Section 2 replaces it with actual storage/serving.
- Task 1.2: ported page assets, theme/bridge helpers and bootstrap injection. Color.js `0.7.1` is a shared production dependency, used only by `html-render/theme.ts`. License recorded; Section 6 still regenerates the phone license list as planned.
- Generator: `bun run html-render:generate`; committed browser assets; `--check` passes. No shortcut forwarding, file-preview bridge, or `t3-` page strings ported.
- Task 1.3: `whenReady` and `mintFresh` return `expiresAt`; `recoverHtmlRenderUrl` and `FrozenHtmlRenderUrl` exported from session-ui core with the planned same-bucket attempt behaviour.
- Continuation base: `c670d086529f99b1ffb0c1a90f08fbb4b410839f`. New failing tests were observed before implementing each task. All 85 tests across five task files pass, run one file per process; typecheck, scoped lint, format and generator check pass.
- t3code clone verified at `6e8a33948e2caf4963a86deb9288781371fac866`; attribution entry added for that commit.
- Validation: repository typecheck and lint with worktree ignore removed pass. 249 tests in 13 changed test files pass, one file per run. The shared test was rerun after adding two mixed invalid-height fixtures.
- Sol 6.2 review: **Clear with non-blocking follow-ups**; no blockers/majors. Reviewer independently passed 124 tests. The single minor mixed-height-fixture follow-up is addressed. See `reviews/s1-review-1.md` and `reviews/s1-triage.md`. Review used a T3 delegate under current orchestration rules. Reviewer confirmed the parser owner gate.
- The owner resolved the parser gate. Round 2 confirmed two defects (invalid colour output and head-like text inside quoted attributes); fixed test-first in `1c660ea4`. All 14 shared tests, typecheck, scoped lint, generator check, format and whitespace checks pass. Round 3 cleared bootstrap but confirmed dangling and `none` alpha defects; fixed test-first in `0e64a508`. All 16 shared tests, typecheck, scoped lint, generator check, format and whitespace pass. Fresh round 4 review pending; Section 2 not launched yet. No push.
