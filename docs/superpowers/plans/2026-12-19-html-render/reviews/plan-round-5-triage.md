# Plan review round 5: triage

Report: `plan-round-5.md` (Neon). 0 blockers, 1 major, 6 minors. All confirmed by Opus against the code (t3code `PreviewBrowser.ts:22,245-300` uses its own `zipArchive.ts` over `yauzl`, and no zip library is in `packages/backend/package.json`; `acp-driver.test.ts:441,773,2161` assert `mcpServers: []`; `THIRD_PARTY_LICENSES.md`'s t3code entry is pinned to `33ee8713` and `packages/mobile/scripts/gen-licenses.ts` reads it).

| # | Verdict | Fold |
|---|---|---|
| M1 zip extraction undecided | confirmed | s4: new `zip-archive.ts` over `yauzl` (+ `@types/yauzl`), porting t3code's wrapper and its extract checks exactly; unsafe-archive tests. |
| m1 Task 3.3 needs Task 3.4's `mcpBridgeCommand` | confirmed | s3: Task 3.3 says to do Task 3.4 first. |
| m2 Section 4 files list | confirmed | s4: `index.ts` (preview browser + slots into the service), `mcp-routes.ts`, `THIRD_PARTY_LICENSES.md`. |
| m3 `htmlRenderBaselineTheme()` called | confirmed | s3 passes the function; it now takes optional fonts so Section 4 measures with `baselineTheme(HTML_RENDER_MEASURE_FONTS).dark`. |
| m4 driver test expectations | confirmed | s3: update the exact `mcpServers: []` and Codex `config` expectations to the `taskflow` entry. |
| m5 stray `htmlRenderTheme` | confirmed | s1: not ported; `htmlRenderThemeFromCssVariables` carries the contrast push. |
| m6 licenses | confirmed, broadened | Index Global Constraints: every section lists its ported files under a new `6e8a3394` t3code entry and adds new packages; Section 6 regenerates `licenses.json`. |

Round 5 left one major, now folded. Its fix is local to Section 4 (one helper module and its dependency) and changes no other section's contract, so this triage closes the plan review: **no confirmed blocker or major remains open**. The plan waits for the owner's go and the two pending decisions.
