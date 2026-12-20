# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

**Owner gate before Task 1.2:** choose the portable CSS colour parsing approach, then resume **Section 1** (`s1-shared.md`) with **Sol 6.1** (`gpt-6.1-sol`, `reasoningEffort: "high"`). Task 1.1 is implemented and reviewed; Task 1.2 and Task 1.3 remain. Do not start Section 2.

Task 1.2 requires `htmlRenderThemeFromCssVariables` to accept any CSS colour syntax, including HSL and OKLCH. `packages/shared/src/themes/color-utils.ts:parseCssColor` accepts only hex and RGB; t3code's helper assumes `#rrggbb`. The desktop-only Monaco parser uses DOM APIs, so it cannot be reused in this shared backend/native utility. The plan does not select a portable parser dependency or authorise extending the existing parser. Under `chain.md`'s strict no-design-decisions rule, implementation stops here.

**Question for owner:** should Task 1.2 add a portable CSS Color 4 parser (for example Color.js, with its license recorded), or extend the shared `parseCssColor`? Specify the approach in `s1-shared.md`, including what to do with unreadable values and a translucent `--background` (all other translucent tokens are already specified to composite over that background).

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
| 1 | Shared contracts and page assets | Task 1.1 reviewed; owner gate before 1.2; 1.3 pending | `c826c1d2`, `9dc90a02` |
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

### Section 1 (partial: Task 1.1)

- Base: `b89b764d502c7d67268e7e40f4420280adffdaf3`.
- Added `SdkHtmlRender`, `HtmlRenderTheme`, `HtmlRenderFonts`, render media resource and key, `SdkToolCallItem.htmlRender`, `SystemInfo.media.htmlRender`, shared limits/guide constants, and reference/height/tool-name helpers.
- Desktop and mobile capability producers and providers carry `htmlRenderSupported`, including same-origin capability changes. Required media fixtures updated.
- Temporary backend placeholder: `services/media/media-access.ts:storeEntry` throws `MediaError("not-found")` for `html-render` with a `// Section 2` comment. Section 2 replaces it with actual storage/serving.
- No page assets, generator, theme/protocol implementation, URL recovery, or new dependency yet. No generator check applies until Task 1.2 creates it.
- t3code clone verified at `6e8a33948e2caf4963a86deb9288781371fac866`; attribution entry added for that commit.
- Validation: repository typecheck and lint with worktree ignore removed pass. 249 tests in 13 changed test files pass, one file per run. The shared test was rerun after adding two mixed invalid-height fixtures.
- Sol 6.2 review: **Clear with non-blocking follow-ups**; no blockers/majors. Reviewer independently passed 124 tests. The single minor mixed-height-fixture follow-up is addressed. See `reviews/s1-review-1.md` and `reviews/s1-triage.md`. Review used a T3 delegate under current orchestration rules. Reviewer confirmed the parser owner gate.
- Chain stopped at the owner gate; no Section 2 thread launched. No push.
