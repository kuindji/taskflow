# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

**Consume Section 4 Sol6.2 review round2, then chain onward if Clear.** Final implementation head `b9e84322`; commits `d18d9622`, `f8210b38`, `d46206e8`, `b9e84322`; base `a37d050075316d5fa7c339817ef34c61afa691ed`. Reviewer task `node:delegated-task:command%3Amcp%3A334a2768-d751-47b0-a05e-9d7ade78886e%3Adelegate-task%3Afa2a9329-3409-40b9-9f03-a8068d9844f5` is running. Consume its completion, record `reviews/s4-review-2.md`, verify/triage findings and fix any confirmed defects test-first. If Clear, mark Section4 done and launch **Section5 with Neon high** on this worktree per `chain.md`. Do not begin Section5 before review clears.

No owner choices remain. Owner-approved continuation in `s4-headless-chrome.md` implemented: Antigravity offloaded-preview thumbnails use server-owned staged PNGs plus an opaque previewId (no provider-path reads); oversized PNGs return the requested10MiB error; blocked navigation preserves the original page via204. All5 real-browser tests pass. Final prompting-mode live checks pass for Claude/Codex/Antigravity: attached PNG+signedGET200,9renderheights,storedHTML,noapprovals/errors; sessions and sandbox closed.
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
| 4 | Headless Chrome, preview, measurement | implemented; all acceptance checks pass; Sol6.2 round2 pending | `d18d9622`, `f8210b38`, `d46206e8`, `b9e84322` |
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

- Base `a37d050075316d5fa7c339817ef34c61afa691ed`; installer/proxy/ZIP `d18d9622`, preview/measurement `f8210b38`, owner decisions+review fixes `d46206e8`, server-owned Antigravity preview attachment `b9e84322`. No push/merge/Section5 launch yet.
- **CDP: pipe.** Bun1.5 child_process.spawn passesfds3/4. Parent byte round-trip and real NUL-delimited Browser.getVersion returned HeadlessChrome/158.0.8127.88. Chrome installed in ignored `.superpowers/sdd/s4-headless-chrome/live/config/tools/chrome-headless-shell/mac-arm64/158.0.8127.88/chrome-headless-shell`; real105060087-byte archive matches pinnedSHA256 `69320f6869c4defbbdac8b8fa83aef65dc63975e83bbd06899b75dbea5c464b3`.
- Pinned upstream restored at ignored `.superpowers/sdd/s4-headless-chrome/t3code`, verified6e8a33948e2caf4963a86deb9288781371fac866. Earlier temp clone vanished.
- Task4.1:24 tests and required checks pass, independently Sol6.2 **Clear** (`reviews/s4-task41-review.md`). Full round1 Changes required at f8210b38 (`reviews/s4-review-1.md`): navigation replacement,AGYthumbnail,serialmeasurement,oversizedPNG. All fixed test-first; owner decisions and exact extension recorded in Section4 plan.
- Owner required Antigravity preview support and a clear error for PNG>10MiB; preferred original page preservation on denied navigation. Final implementation uses204 for other main-frame documents and settles canceled load after acknowledgement; original900px page remains and zero loopback requests. Three tabs in one browser restore pinned measurement concurrency;700ms/layout regression failed at6.04s then passed2.82s. Exact10MiB allowed,+1 rejected; real1600x4000high-entropy canvas throughservice also returns exact too_large error.
- Preview metadata adds opaque previewId. Server PNG staged under existing MediaStore budget, session-bound64-entry cap/5minTTL; synchronous verified Antigravity claim adopts into existing tool-image path with digestdedup/accounting/fencing. No provider-selected file read. Expiry/eviction/forget/dispose/startup cleanup and latechunks/repeated/inline updates covered.
- Latest implementation validation: **164 tests across9files pass** (ACP109,sink12,mediaStore15,service6,registry6,tool-render2,ledger2,mediaE2E6,MCP6);root typecheck,scopedlint withignore removed,format,whitespace pass. Parent realbrowser **5pass,55assertions**, covering render/console/positivecontrols/CSP/proxy/file/path/WebRTC/cleanup/9widths/navigation/delayedfonts.
- Final live sandbox:realHOME,process-onlySHELL=/bin/bash,isolatedconfigabove,ephemeralport50856. Claude2.1.353 session `0e018007-80c0-4734-a610-b962ff47ecd7`;Codex0.179.0 `20e7c508-4f92-4ed0-b2b6-c4ae212b59b4`;Antigravity1.6.1 `84d41016-fe1e-4ff9-b54b-8819d18be466`. Default prompting modes,HTTP; allpreview+render,noapproval/error,tool-outputPNG attached and signedGET200 image/png2694bytes validPNGsignature;9heights(all256),storedHTML verified beforeclose. AGYpreview `982c0450-c7df-41e8-864d-ce824f1cd875`,render `d3daefa2-76cd-4927-ac23-3435bd10209a`.
- Evidence ignored `.superpowers/sdd/s4-headless-chrome/live/final-results.log` and results-*.json/PNGs; earlier AGYfail and firstfixedcheck retained separately. Allsessionsclosed,ownedsandboxPID55013stopped; otherTaskflowprocessesuntouched. This is backend/transcript+signedimage acceptance; client visual work remains Sections5/6.
- Sol6.2 round2 finalreview running; consume it and triage before declaringdone/chaining.
