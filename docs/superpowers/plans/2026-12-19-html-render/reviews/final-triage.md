# Final review triage (Section 7, Task 7.2)

Base for the feature: `b89b764d`. Reviewer: Sol 6.2 (`gpt-6.2-sol`), Mode B (`codex exec`) over `.superpowers/sdd/s7/feature.diff` (docs, lockfiles, licenses and generated assets excluded). Every finding verified by Opus.

## Round 1 (`final-review-1.md`, at `699875b5`): Not clear

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P1 | Two identical `html_render` calls: B completes first without its ID and takes A's record by input; A then reports its exact ID, which is gone, so A shows no page. | **Confirmed** (code trace; the same logic is in t3code's `takeHtmlRender` at `6e8a3394`, so a faithful port). Review Focus 2 covers dropped results and out-of-order completion. Severity P2 in practice: it needs identical page, title and height plus a dropped result. | `9d560fbd`: on a completed call, a reported ID that is no longer in the ledger falls back to input matching, which returns the identical page that is left. Test: `tool-render.test.ts` "a reported ID that an identical earlier completion took falls back to the input" (red before, green after). |
| 2 | P1 | Antigravity completion with summary text in `content` and the exact ID only in `rawOutput.Result.structuredContent`: the resolver reads the summary, falls back to an ambiguous input (same path re-published) and attaches nothing. | **Confirmed as a code path, not seen live.** Antigravity 1.6.1 in today's run put our JSON (with `htmlRender`) in `content` (`.sdk.jsonl` of the S7 antigravity session). The design (`s3-antigravity-neon.md`) lists "summary text plus structured `rawOutput`" as a known variant, so the hardening is in scope. P2. | `9d560fbd`: `resolveToolHtmlRender` takes `rawOutput` and reads `structuredContent.htmlRender` (also under `result`/`Result`) when the text carries no ID; the ACP driver passes `merged.rawOutput`. Tests: `tool-render.test.ts` structured-content case; `acp-driver.test.ts` "Antigravity summary completions use the render ID in structured MCP output" (red without the driver line, green with it). |
| 3 | P2 | iOS: page reaches DOMContentLoaded while an image stalls; `loaded` stays false until `onLoadEnd`, so the spinner stays over a usable page and theme changes are not sent. | **Confirmed** (code trace: `onMessage` dom-ready only cleared the watchdog; theme send and `setLoaded` lived only in `onLoadEnd`). | `deec767f`: one `markPageReady` for dom-ready and `onLoadEnd`: clears the watchdog, hides the spinner, sends a theme changed during load once per load. `autoRetried` still resets only on `onLoadEnd`. Test: `HtmlRender.test.tsx` "DOMContentLoaded hides the spinner and applies theme changes while a subresource stalls" (red before). |
| 4 | P3 | `HTML_RENDER_MCP_SERVER` exported with no consumer; drivers spell `"taskflow"`. | **Confirmed.** | `9d560fbd`: the Claude, Codex and ACP drivers and the MCP `serverInfo` use the constant. Codex/ACP `clientInfo.name: "taskflow"` is the app name, not the server, and stays. |

Validation after the fixes: all 57 test files the feature touched pass, one file per `bun test` run from the repo root (`stdio-bridge.test.ts` spawns `packages/backend/src/index.ts` by a root-relative path, so it fails when run from `packages/backend`); `bun run typecheck`; scoped oxlint on 145 files (one expected `only-export-components` warning in `HtmlRenderRow.tsx`); `bun run html-render:generate -- --check`; `git diff --check`.

## Round 2 (`final-review-2.md`, at `deec767f`): Not clear

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P1 | Regression from round 1's fallback: A's record is evicted (64-entry ledger), B is published from the same path with different HTML; A reports its exact ID, falls back to input and takes B's page; B's row gets nothing. | **Confirmed** (test red on `9d560fbd`). | `9544bd3d`: the resolver no longer falls back. The ledger remembers, for an ID consumed by an input match, the page that match took (snapshot, path, title, height), and only a reported ID in that state may take a record with that same page. Test: `tool-render.test.ts` "an evicted render's reported ID never takes another call's page from the same path"; the round 1 identical-page test still passes through the ledger. |
| 2 | P2 | iOS: page reloads itself after a theme switch; the new document starts from the URL's theme, but the theme marker still says "shown", so the switch is lost. | **Confirmed** (test red). | `a7ab4d99`: every DOM-ready message is a new document, so it clears the marker before `markPageReady`. Test: `HtmlRender.test.tsx` "a page that reloads itself gets the theme switched after its first load". Live theme switch re-checked on the iPhone with this code. |
| 3 | P3 | Claude's `allowedTools` and the shared tool-name matcher still spell `taskflow`. | **Confirmed.** | `9544bd3d`: both built from `HTML_RENDER_MCP_SERVER`. |

Validation after round 2 fixes: 57/57 touched test files (from the repo root), typecheck, scoped oxlint (one expected warning), generator `--check`, `bun fmt --check`, `git diff --check`.

## Round 3 (`final-review-3.md`, at `a7ab4d99`): Not clear

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P1 (Sol) | A's record is evicted (64 other unclaimed records), B is published from the same path; A's summary-only completion input-matches B. | **Accepted residual, P3.** Needs 64 unclaimed records between publish and completion. It is the input-matching rule ported from t3code (`matchingPageIndex` takes the first record for a path; "completions arrive in publish order"), not a Section 7 change. Closing it means a tombstone that would also cost B its page on a summary-only completion: a design call for the owner. | – |
| 2 | P1 (Sol) | Codex replays A's summary completion after 64 later completions evicted A's retained metadata; A's row switches to B's page. | **Accepted residual, P3.** Same eviction bound in the Codex driver; needs a replayed completion after 64 others. Owner decision with #1. | – |
| 3 | P2 | A failed call whose ID an identical input match took substitutes a sibling's identical record and discards it. | **Confirmed** (introduced by round 2's substitution). | `219a123c`: substitution is opt-in (`orIdenticalPage`), set only for completed calls. Test: "a failed call whose ID an identical page took never discards a sibling's page" (red before). |
| 4 | P2 | iOS: the bootstrap strips the theme fragment, so a page that reloads itself starts from the baseline theme; no injection when the host theme never changed. | **Confirmed.** | `e9c801db`: every document after the first of a WebView mount gets the theme. Test: "a page that reloads itself gets the current theme even when it never changed" (red before). |
| 5 | P2 | iOS: a self-reload that drops mid-body after headers is not watched (page counts as loaded). | **Accepted residual.** Re-arming the watchdog on reload needs `onLoadStart`, which the iOS history shim also fires; those events caused round 8's P1 in Section 6. Rare: the page must reload itself and the connection drop mid-body. | – |

Validation after round 3 fixes: 57/57 touched test files from the repo root, typecheck, scoped oxlint (one expected warning), `bun fmt --check`, `git diff --check`.

## Round 4 (`final-review-4.md`, at `e9c801db`): Not clear

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P1 | Codex: completion with `Shown` in `result.content` and the exact ID only in `result.structuredContent`; the driver passes only the text, the path lookup is ambiguous, the row gets no page. | **Confirmed as a code path** (same class as round 1 #2 for ACP). Our MCP server puts the JSON in the text block, so a live Codex run is not affected today. | `986791fe`: Codex passes `rawItem.result` as `rawOutput`. Test: `codex-driver.test.ts` "a summary completion uses the render ID in the MCP result's structured content" (red without the line). |

Round 4 also verified `219a123c` and `e9c801db` (both tests fail on their parents).

## Round 5 (`final-review-5.md`, at `986791fe`): **Clear**

The Codex fix verified (test fails on the parent). No Claude Agent SDK payload carries the ID only in structured output (our MCP server puts the JSON in the text block; saved Claude runs confirm it). No further P0/P1. Full validation at `986791fe`: 57/57 touched test files, typecheck, scoped oxlint, generator `--check`.

## Open for the owner

- Accepted residuals: round 3 #1/#2 (render matching after 64-record/64-completion eviction, ported t3code input matching) and #5 (iOS self-reload stall without watchdog).
