# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

Implement **Section 6 Tasks 6.1–6.3** (`s6-mobile.md`) with **Neon** (`antigravity`, `gemini-4-neon`, `thought_level: "high"`), per `chain.md`, then review with Sol 6.2 and chain onward to Section 6 Task 6.4 (Opus). Section 5 is complete and **Clear** after round 6 at `c977f544`; see `reviews/s5-review-6.md` and `reviews/s5-triage.md`. No open findings or owner gates.

Section 5 desktop live checks passed in both Vite browser and packaged-style Electron (`file://`) builds (`reviews/s5/*.png`). **SSH tunnel: unverified** (no second machine available; recorded for the owner gate in Section 7). The pinned headless Chrome browser remains available at the path in Section 4 facts.
Owner scope update (2026-12-20): **Kimi and OpenCode are out of scope for this delivery, OpenCode provisionally**. Their historical live results below are evidence only and no longer gate the chain. Current acceptance covers **Claude, Codex and Antigravity**, whose Section 3 render checks passed live. Preserve existing deferred-agent support/tests. The owner delegated the Antigravity adapter decision to Neon; no further owner choice is needed for that amendment.

The earlier deny-only prompt was caused by classifying verified `call_mcp_tool` wrappers as shell commands without an explicit command. One Antigravity-gated decoder now unwraps server/tool/Arguments for transcript and permission paths, maps MCP calls to generic tool items, retains identity/arguments across sparse updates, and auto-approves only decoded `taskflow` HTML calls using the agent's own option IDs. Other MCP calls and shell commands retain normal prompting. Original Section 3 was Clear at round 2 (`921ba5f3`); round 3 cleared the Antigravity follow-up at `29d58e73`. No minimal MCP handshake rejection occurred, so the SDK transport fallback was not needed.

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
| 3 | MCP endpoint, drivers, live check (gate) | done; in-scope live checks pass; Sol 6.2 **Clear**, round 3 | `ec0673a8`, `484155be`, `8c72b9ba`, `1bfb24de`, `921ba5f3`, `29d58e73` |
| 4 | Headless Chrome, preview, measurement | done; Sol 6.2 **Clear**, round 3 | `d18d9622`, `f8210b38`, `d46206e8`, `b9e84322`, `cec055ea` |
| 5 | Desktop | done; Sol 6.2 **Clear**, round 6 | `31bd127c`, `2e3075aa`, `c3da2a24`, `3a16847e`, `dded88af`, `ef8a4cfe`, `c977f544` |
| 6 | Phone and iPad (6.4 by Opus) | – | – |
| 7 | Verification and final review (Opus) | – | – |

## Facts for every section

- **Worktree is shared** with other sessions on `task/mobile-companion-app-plan`. Stage by explicit path. Never `git add -A`, stash, reset, `checkout .`, rebase, amend others' commits, or push. No commit trailers. The owner said not to merge the branch.
- **t3code clone** at `6e8a3394`, for read-only use: `.superpowers/sdd/s4-headless-chrome/t3code` on this worktree. The earlier `/private/tmp` clone disappeared; Section 4 restored and verified this ignored clone. If it's gone: `git clone --depth 1 https://github.com/pingdotgg/t3code` into your scratchpad and check that `git log -1` is `6e8a3394` (else `git fetch --depth 1 origin 6e8a3394 && git checkout 6e8a3394`).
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


### Section 3

- Base: `8519d1dde9ff68c01a96f4019cba9e5ac63f639d`. Working tree was clean. Tasks 3.1 and 3.2, then 3.4 before 3.3, implemented by Sol 6.1 high. No Section 4 code, pushes or merges.
- Added stateless JSON MCP POST handler and the exact ported `html_render` tool. Notifications return 202; GET/DELETE return 405 after guards. Real-listener tests verify sdk-agent scoping, all three allowed-Origin forms refused, master/mobile refusal, unauthenticated 401, Tailnet agent rejection (401), and a 12-second tool result surviving Bun's default idle deadline.
- Backend builds one render service and shares media forbidden roots. Lifecycle supplies the same scoped token to drivers and MCP, binds ledger lookup by session, and forgets ledger state on SDK stop/natural exit/close.
- Stdio bridge sends JSON+SSE Accept, handles JSON and SSE results, preserves request IDs on HTTP/network errors, and exits on EOF. Development and compiled `mcp-stdio-bridge` exchanges passed without starting a backend or creating a data directory. Compiled output deleted.
- Claude HTTP config has 120000 ms timeout and both pre-approved tool names; callback allows them in prompting modes. Codex start/resume overrides use a 120-second timeout; dedicated elicitation handler handles one-call forms, cancelling URL/unfillable forms and preserving other-server rejection. Installed Codex 0.179.0 JSON schemas expose connector/app approval config, but no MCP-server/tool approval key; no additional override chosen.
- ACP HTTP capability reads v1/v2 and v1 snake-case fields; only Antigravity opts into HTTP. OpenCode/Kimi use stdio even when advertising HTTP. All new/load/resume branches receive the server. Synthetic permission tests retain opaque option IDs; driver fixtures cover HTTP opt-in and absent capabilities.
- All drivers use Section 2's `resolveToolHtmlRender`. Codex uses one bounded record map for images/render/status, preserving terminal references after active-map eviction and after a later image-bearing update. Tests cover reverse/repeated completions, failure draining by reported ID, and the existing image suites.
- Validation: **401 tests in 11 backend files passed**, one file per process, including 60 Claude, 67 Codex, 103 ACP, 23 ACP protocol, 50 manager, 85 listener, and 13 MCP/route/elicitation tests. Root typecheck, scoped lint (worktree ignore removed), formatting and whitespace checks passed. After lint fixes, the four touched files were rerun: 168 tests pass; root typecheck and scoped lint pass again.
- Review round 1: Sol 6.2 high returned **Changes required** with two confirmed transcript regressions. Parent reproduced both failing tests, then fixed ACP reference retention across content chunks and Codex media retention across unrelated text-only calls. See `reviews/s3-review-1.md` and `reviews/s3-triage.md`; fix commit `921ba5f3`. Full affected suites pass: **104 ACP + 68 Codex = 172 tests**, including two new regressions (403 tests across the original 11-file scope when combined with unchanged prior results). Root typecheck, scoped lint, formatting and whitespace checks pass. Round 2 Sol 6.2 high verdict: **Clear for the implemented scope** at `921ba5f3`, no new material defects. Reviewer independently ran **265 fixture tests**, including the full ACP, Codex and Claude suites; all passed, with clean whitespace checks and no live sessions. See `reviews/s3-review-2.md`. The later owner scope update excludes Kimi/OpenCode. Antigravity subsequently passed live at `29d58e73`; follow-up review round 3 is Clear.

### Live agent check (Section 3, 2026-12-20)

Real HOME, isolated `TASKFLOW_CONFIG_DIR`, `TASKFLOW_DEV=1`, loopback port 47841; sessions created/subscribed/prompted over WS. `SHELL=/bin/bash` was set only for the sandbox process because the user's zsh startup hung before listener initialization; user shell configuration was not changed. All test sessions were closed. Sandbox files/logs live in ignored `.superpowers/sdd/s3-mcp-drivers/live/`; no credentials are copied into tracked evidence.

| Agent | Transport | Saw/called tool | Emitted toolName | Output has render JSON | item.htmlRender | Approval | Stored HTML verified before session close | html_preview (Section 4) |
|---|---|---|---|---|---|---|---|---|
| Claude 2.1.353 | HTTP | yes | `mcp__taskflow__html_render` | yes | yes | none | `a985955f-7e81-4d30-96da-18d71027775f.html` | PASS: attached PNG, signed GET 200, no prompt |
| Codex 0.179.0 | HTTP | yes | `taskflow/html_render` | yes | yes | none | `70fb25d0-32a3-404a-b075-70bdab25e409.html` | PASS: attached PNG, signed GET 200, no prompt |
| OpenCode 2.0.29 | stdio | yes, nested | `execute` | yes | **no** | none | `5dbfe21f-e14c-423a-b8ef-04ded11bec40.html` | deferred |
| Kimi 0.29.2 | stdio configured | not reached | none | not reached | not reached | authentication required at session/new | none | deferred |
| Antigravity 1.6.1 | HTTP | yes | `taskflow/html_render` (decoded `call_mcp_tool`) | yes | yes | none | `91c083b7-fa2f-4f4a-9099-7a5e73beaeba.html` | PASS: offload fallback attached PNG, signed GET200, no prompt |

Claude/Codex were each rerun to verify actual render-file presence. All published check pages had title `check`, height 120 and source `<!doctype html><h1>ok</h1>`. OpenCode/Antigravity wire evidence was captured by a scratch-only prototype wrapper around the JSON-RPC dispatch method; production code has no debug capture. The transport is usable for OpenCode and Antigravity (the latter discovered/read the tool schema); changing the MCP server library would not define the missing transcript/permission wrapper behavior.


### Antigravity follow-up (2026-12-20)

- Owner asked Neon for the best approach. Recommendation saved verbatim in `reviews/s3-antigravity-neon.md`; verified the actual root cause in protocol classification and the driver's intentional deny-only shell-command safety branch. Adopted the concrete plan amendment and implemented at `29d58e73` (base `b499185b`).
- Protocol/driver regressions failed before implementation. Full affected suites now pass: **107 ACP + 25 protocol = 132 tests**. Root typecheck, scoped lint with the worktree ignore removed, formatting and whitespace checks pass. Tests verify real wrapper approval with opaque IDs, negative identity cases, unrelated MCP/shell prompts, unwrapped arguments after sparse completions/chunks, and MCP errors leaving sibling renders untouched.
- Live session `3bc24a6a-9b3c-43b6-a709-72602fcaace0`: Antigravity 1.6.1, HTTP, manual permission mode. Called `taskflow/html_render`, completed with JSON output and `item.htmlRender` `{ renderId: "91c083b7-fa2f-4f4a-9099-7a5e73beaeba", title: "check", height: 120 }`; stored file verified before session close; no approval or error events. This directly verifies the post-approval completion shape and closes the prior Antigravity live gate. Log: ignored `.superpowers/sdd/s3-mcp-drivers/live/agy-fixed-results.log`.
- Used the same isolated sandbox with real HOME and process-only `SHELL=/bin/bash`; test session closed and sandbox backend stopped. No edits to user shell settings, no other Taskflow processes stopped.
- Sol 6.2 high follow-up review round 3: **Clear** at `29d58e73`, no material findings. Reviewer independently reran all 132 ACP protocol/driver tests and checked whitespace; all passed. Reviewer also inspected the saved Antigravity live evidence. See `reviews/s3-review-3.md` and `reviews/s3-triage.md`. Section 3 is complete for the owner's accepted agent scope; chain proceeds to Section 4. No push or merge.

### Section 4

- Base: `a37d050075316d5fa7c339817ef34c61afa691ed`. Commits: installer/proxy/ZIP `d18d9622`, preview/measurement `f8210b38`, review fixes and owner decisions `d46206e8`, Antigravity image attachment `b9e84322`. Nothing pushed or merged; Section 5 has not started.
- **CDP transport: pipe.** Bun 1.5 passes file descriptors 3/4. Parent verified both a byte round-trip and real NUL-delimited `Browser.getVersion`, returning `HeadlessChrome/158.0.8127.88`. The browser is installed in ignored `.superpowers/sdd/s4-headless-chrome/live/config/tools/chrome-headless-shell/mac-arm64/158.0.8127.88/chrome-headless-shell`. Its 105,060,087-byte archive matches pinned SHA-256 `69320f6869c4defbbdac8b8fa83aef65dc63975e83bbd06899b75dbea5c464b3`.
- Pinned upstream clone: ignored `.superpowers/sdd/s4-headless-chrome/t3code`, verified at `6e8a33948e2caf4963a86deb9288781371fac866`. The earlier temporary clone disappeared.
- Task 4.1 passed 24 tests and required checks; independently **Clear** from Sol 6.2 (`reviews/s4-task41-review.md`). Full review round 1 required changes for navigation replacement, Antigravity thumbnails, serial measurement, and oversized PNGs. All four are addressed test-first; owner decisions and the extension contract are in the Section 4 plan.
- Navigation now receives a 204 for other main-frame documents and settles the interrupted load after acknowledgement. The original 900px page remains, with zero loopback requests. Three tabs in one browser restore pinned measurement concurrency: the delayed-layout regression failed at 6.04s, then passed in 2.82s. Exact 10 MiB PNGs are allowed; one byte over returns the requested error. A real 1600×4000 high-entropy canvas also returned that error through the service.
- Preview metadata adds `previewId`. A session-bound registry stages server-generated PNGs under existing storage budgets, with a 64-entry cap and five-minute TTL. Verified Antigravity calls adopt them synchronously into existing tool-image storage. No provider-selected paths are read. Tests cover accounting, fencing, expiry, eviction, teardown, restart, repeated updates, late chunks and inline deduplication.
- Latest validation: **164 tests in nine files pass** (ACP 109, image sink 12, media store 15, service 6, registry 6, render resolver 2, ledger 2, media end-to-end 6, MCP 6). Repository typecheck, scoped lint, formatting and whitespace checks pass. Parent real-browser suite: **5 passed, 55 assertions**, including rendering, console, positive controls, isolation, cleanup, nine widths, navigation and delayed fonts.
- Final live checks used real HOME, process-only `SHELL=/bin/bash`, isolated config above, and ephemeral port 50856. Sessions: Claude 2.1.353 `0e018007-80c0-4734-a610-b962ff47ecd7`; Codex 0.179.0 `20e7c508-4f92-4ed0-b2b6-c4ae212b59b4`; Antigravity 1.6.1 `84d41016-fe1e-4ff9-b54b-8819d18be466`. All used HTTP in prompting modes. Each attached a preview PNG served through a signed URL (200, image/png, 2,694 bytes, valid PNG signature), retained nine render heights, and stored its HTML before close. No approval or error events occurred. Antigravity preview ID: `982c0450-c7df-41e8-864d-ce824f1cd875`; render ID: `d3daefa2-76cd-4927-ac23-3435bd10209a`.
- Evidence: ignored `.superpowers/sdd/s4-headless-chrome/live/final-results.log`, timestamped JSON files and PNGs. Earlier failure evidence is retained separately. All test sessions closed and owned sandbox PID 55013 stopped; other Taskflow processes untouched. Client visual acceptance remains in Sections 5/6.
- Round 2 confirmed all earlier fixes but found a duplicate quota reservation for inline previews. Parent independently reproduced it, then `cec055ea` fixed it test-first: successful Claude/Codex previews pass their ID into the sink; exact incoming PNG digest and session-bound ID must match before staged ownership transfers. No duplicate reservation or sibling consumption; raw fallback remains for unknown/mismatched IDs.
- Latest checks: **272 tests across seven files pass** (Claude 61, Codex 70, ACP 109, registry 8, sink 12, media end-to-end 6, service 6). Root typecheck, scoped lint (nine changed files, 124 rules, zero diagnostics), formatting and whitespace pass. New fixture reuses real service staging and verifies signed PNG GET with room for exactly one copy. Parent's `quota-fixed.ts` also verifies adoption and lookup at one-copy capacity.
- Latest changed-driver live checks: Claude session `6ec1744e-8a91-4e8a-8cad-6295fca88f3f`, Codex `6cc3760f-7f2d-4d65-a8e4-cf0918338caa`; HTTP, prompting modes, preview PNG attached/signed GET 200, nine render heights, stored HTML, no approvals/errors. Evidence: ignored `live/quota-final-results.log`. Both sessions closed and owned sandbox PID 15053 stopped. Antigravity's prior live pass remains applicable; its claim behavior is unchanged and the full ACP suite passes.
- Sol 6.2 round 3 returned **Clear** at `cec055ea`, no material findings or follow-ups. Reviewer independently passed 308 tests across 12 suites, including the five real-browser tests, and root typecheck/format/whitespace. Recorded live evidence verified. Section 4 is complete; continue to Section 5.

### Section 5

- Base: `da74b4bfb1888857050c4390182029235ebdee4a`. Implemented by Neon (`gemini-4-neon`, high); reviewed by Sol 6.2 high through `c977f544`.
- Added `packages/session-ui/src/html-render/{html-render-bridge.ts,use-html-render-theme.ts,HtmlRenderDocument.tsx,HtmlRenderFrame.tsx,HtmlRenderDialog.tsx}`, `collectWorkGroupRenders` in `work-group-media.ts`, `SessionMedia.viewerOpen` in `media-context.ts` / `MediaContext.tsx` (false when `openViewerOverride` is used; suppresses dialog Escape while the built-in lightbox is open), and `SdkTimeline.tsx` integration after the collapsed work group's `ViewedImagesStrip`. Attribution recorded in `THIRD_PARTY_LICENSES.md`.
- **Iframe error detection & reload verification (deviation from initial draft, resolved across rounds 1–5):** browsers fire `load` (not `error`) for HTTP 404/503 responses and network errors, and React does not attach non-bubbling `error` listeners directly on `<iframe>`. `HtmlRenderDocument` listens directly for `error` on the iframe element and verifies every `load` (initial and reload) via one-shot `PAGE_READY_METHOD` (`taskflow/notifications/ready`, emitted by `bootstrap.js` on `window.load`) plus `PAGE_UNLOAD_METHOD` (`taskflow/notifications/unload`, emitted on `pagehide`), regenerated in `assets.generated.ts`. `HtmlRenderDialog` also renders `"Page unavailable"` + Retry using `recoverHtmlRenderUrl` (preserving `?fullscreen` and keeping the inline frozen URL untouched).
- **Live desktop checks (2026-12-20):** isolated sandbox (`SHELL=/bin/bash`, real `HOME`, `TASKFLOW_CONFIG_DIR=.superpowers/sdd/s5-desktop/live/config`, port 47851), Claude 2.1.353 rendered `"Three.js & Chart Demo"` and `"Network CSP Fixture"` with zero approvals/errors and 9 measured heights each. Verified in **both** desktop hosts:
  - **Browser (Vite dev build)** and **packaged-style Electron (`loadFile(getUIPath())`)**: inline Three.js CDN scene dragged smoothly (`rotY=0.40 rotX=0.35` → `rotY=2.02 rotX=1.07`); Appearance theme switch (Catppuccin Mocha → Journal Light) recoloured live (`#1e1e2e`/`rgb(137, 180, 250)` → `#f2ede8`/`rgb(135, 51, 85)`) without changing `iframe.src` or losing 3D rotation state; Full screen opened with `?fullscreen` (omitting `contain-scroll`), and Escape closed it.
  - **Network CSP fixture (both hosts, with owner-approved fetch directives):** `http://127.0.0.1:47851/api/system`, `http://192.168.1.1/ping`, and `ws://127.0.0.1:47851` were all blocked by CSP (`connect-src`, console refusals observed); `https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js` ran (`OK (THREE r170)`); `https://127.0.0.1:47851/api/system` was not blocked by CSP and failed for lack of TLS (`NET-ERROR: TypeError: Failed to fetch` — recorded as the known residual).
  - Screenshots saved in `reviews/s5/{vite,electron}-{inline-dark,theme-light,fullscreen,csp-fixture}.png`. All owned sandbox processes stopped and Electron profile cache removed.
  - **SSH tunnel: unverified** (no second machine available; left for Section 7 owner gate).
- **Validation & Sol 6.2 review:** 74 tests across 11 files pass one file per process (58 Section 5 + lightbox/timeline/recovery tests including 3 pinned-Chrome browser suites covering Escape, `contain-scroll`, HTTP 404/503 + dialog Retry, interrupted load, resize + 404/503 GET/HEAD reloads, and cross-site 650ms busy-script loads/reloads, plus 16 shared `html-render.test.ts` tests). `bun run html-render:generate -- --check`, repository `bun run typecheck`, scoped Oxlint (19 TS files, 124 rules, zero diagnostics), scoped `bun fmt --check`, and `git diff --check` pass. Sol 6.2 round 6 verdict: **Clear** at `c977f544` (`reviews/s5-review-6.md`, `reviews/s5-triage.md`). No open findings; chain proceeds to Section 6 (Tasks 6.1–6.3).
