# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

Implement **Section 3** (`s3-mcp-drivers.md`) with **Sol 6.1** (`gpt-6.1-sol`, `reasoningEffort: "high"`), per `chain.md`, then review with Sol 6.2 and chain to Section 4. Section 2 is complete and **Clear** after round 5; no open findings or owner gates. Task 3.5's live-agent fallback gate remains as specified in the chain.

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
| 1 | Shared contracts and page assets | done; Sol 6.2 Clear, round 4 | `c826c1d2`, `9dc90a02`, `be4fefab`, `991af0c9`, `1c660ea4`, `0e64a508` |
| 2 | Backend render store, publish, serving | done; Sol 6.2 Clear, round 5 | `2ac4b659`, `47205255`, `631383e9`, `0b36473e`, `8129d871`, `a8d062b2`, `ccaf08a6` |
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
- Sol 6.2 final verdict: **Clear**, round 4 at `0e64a508`. No material defects or follow-ups. Reviewer independently verified 232 tests across eight files plus repository typecheck, scoped lint/format, generator and whitespace checks. See `reviews/s1-review-4.md` and `reviews/s1-triage.md`.
- All confirmed review findings were fixed test-first: mixed-height fixture (`9dc90a02`), invalid parsed colour outputs and quoted-attribute injection (`1c660ea4`), dangling and CSS `none` alpha (`0e64a508`). All 16 shared tests and required checks pass. Reviews used T3 delegates under current orchestration rules.
- Owner parser gate resolved; no open findings. No push or merge. Chain proceeds to Section 2 on this worktree.

### Section 2

- Base: `6c5e759e852a56514d5a0ec85f7d1d682ec77e0a`. Implemented and fixed by Sol 6.1 high; reviewed by Sol 6.2 high through `ccaf08a6`.
- Added the bounded local file reader, canonical page validation, viewport-height rejection, local image inlining, per-session ledger, driver-neutral tool completion resolver, and atomic publish into the existing budgeted `html` media area. Section 3 owns service wiring in `index.ts`; Section 4 adds measurement.
- Baseline themes: no backend default dark/light pair exists; used the first bundled dark/light records, **Ayu Dark (`ayu`) / Journal Light (`journal-light`)**, through `deriveTheme` and `htmlRenderThemeFromCssVariables`.
- Exact render expiry: `(floor((now + (urlTtlMs ?? MEDIA_LIMITS.urlTtlMs)) / 1_800_000) + 1) * 1_800_000`. Default TTL is 60 minutes, yielding an actual lifetime **strictly greater than 60 and at most 90 minutes**. Same principal/session/resource/download claims in one bucket yield the same URL; no per-mint randomness.
- HTML serving uses the shared CSP and charset; fullscreen Escape suffix streams from the verified fd. Download behavior is preserved. Capability is advertised; valid references survive metadata checkpoints, replay, and bounded history pages. End-to-end tests cover kept/checkpoint/dropped transcript items after restart and revocation on session deletion.
- Owner-approved ledger amendment: required `HtmlRenderSource.snapshotHash`, SHA-256 of the exact prepared stored bytes. Original-source hashes and independently copied 8,000-character tails match raw/truncated input. Snapshot hashes decide whether multiple matches are interchangeable; differing snapshots return null without consuming candidates. Reported IDs remain authoritative.
- Owner-approved failure amendment: failed/isError calls drain **only by a valid reported render ID**. No-ID failures never call `take`, preserving successful siblings. Previous attached refs and repeated terminal handling remain as specified. Both approved rules are in Section 2's interfaces and tests; Section 3 must reuse `resolveToolHtmlRender`.
- Local images: shared attribute scanner and srcset candidate loop use HTML ASCII whitespace; decode entity delimiters before tokenization and map decoded URL spans back to original markup. Quoted/unquoted src and srcset preserve literal/entity-encoded U+00A0/U+202F in filenames, descriptor/separator syntax, and report missing/forbidden full paths.
- Dependencies `character-entities` 2.0.2 and `character-entities-legacy` 3.0.0 support the ported HTML attribute decoder; attribution and MIT licenses recorded.
- All confirmed review findings were fixed test-first. Copying ledger tails reduced retained heap for eight 16 MiB pages from about 128 MiB extra to about 0.14 MiB extra. Snapshot ambiguity, failed duplicate ordering, responsive attributes, encoded delimiters, and Unicode filenames have regressions.
- Final validation by parent and reviewer: **196 tests in 17 backend files pass**, one file per process; repository typecheck, scoped lint with the worktree ignore removed, formatting and whitespace checks pass. Reviewer also independently exercised real publisher/store scenarios.
- Sol 6.2 final verdict: **Clear**, round 5 at `ccaf08a6`, no material defects or follow-ups. See `reviews/s2-review-5.md` and `reviews/s2-triage.md`. Reviews used T3 delegates under current orchestration rules.
- No open findings or owner gates. No push or merge. Chain proceeds to Section 3 on this worktree.
