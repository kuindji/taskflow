# Plan review, round 5: live pages in chat (`html_render`)

Checked all round-4 folds against Taskflow and t3code (`6e8a3394`), followed by a full pass across the spec, index, and Sections 1–7.

## Round-4 fix check

- **`SessionMedia.viewerOpen` (Section 5):** Confirmed clean against `packages/session-ui/src/media/media-context.ts:14-31`, `MediaContext.tsx:79-116`, `MediaContext.test.tsx` (no exact `toEqual` on `useSessionMedia()`), and `packages/mobile/src/session/media/MediaProvider.tsx:93-102`.
- **`readHtmlRenderImageRequest` `data:image/<subtype>` only (Section 1):** Confirmed consistent with `packages/shared/src/utils/media-kind.ts:81` (`mediaMimeType`), `packages/session-ui/src/media/media-items.ts:106-122` (`mediaItemFromDestination`), `packages/mobile/src/native/media-file-store.ts:30-55` (`receiveDataUri`), and `packages/mobile/src/session/media/MediaViewerSession.ts:136-143`. Nothing in Sections 5–6 still assumes `http(s)` image sources.
- **Service built in `index.ts` by Section 3 + Section 2 `baseline-theme.ts`:** Confirmed `packages/backend/src/index.ts:145` (`mediaStore`), `:342` (`createSessionLifecycle`), and `:435-445` (`mediaAccess` forbidden roots). Two minor follow-ups remain (m3 on `baselineTheme: htmlRenderBaselineTheme()` in Section 3; m2 on updating `index.ts` in Section 4).
- **`WebSocketProvider.test.tsx` update in Section 1:** Confirmed exact `toEqual` at `packages/ui/src/providers/WebSocketProvider.test.tsx:74-78`.

## Blockers

None.

## Majors

### M1. Section 4 leaves chrome-headless-shell zip extraction undecided (`yauzl` is not in `packages/backend`)

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s4-headless-chrome.md:5, 11-22, 47`; `docs/superpowers/plans/2026-12-19-html-render/chain.md:15`
- **Code:** t3code `apps/server/src/preview/PreviewBrowser.ts:22, 242-304` and `apps/server/src/zipArchive.ts:4`; Taskflow `packages/backend/package.json:25-34`
- **Problem:** `s4-headless-chrome.md` tells the implementer to port t3code's `PreviewBrowser.ts` ("verify size + SHA-256 from the pinned table (copied from t3code), extract, chmod +x"). Upstream `PreviewBrowser.ts` uses `yauzl` (via `apps/server/src/zipArchive.ts:4`) to stream-extract the ~105 MiB archive, reject unsafe entries (`..`, symlinks, encrypted entries, unsupported compression methods), and preserve Unix executable bits (`unixMode & 0o777`) on both `chrome-headless-shell` and its shared libraries. Taskflow's `packages/backend/package.json:25-34` has no zip library at all, and `s4-headless-chrome.md` neither lists `packages/backend/package.json` under `## Files` nor specifies how extraction should be implemented (add `yauzl` + `@types/yauzl`, write a minimal reader over `node:zlib`, or shell out). Under `chain.md:15` ("make no design decisions, stop and write the question in `handoff.md` when the plan doesn't decide something"), a fresh Neon session will stop at Task 4.1.
- **Fix:** Decide the extraction mechanism explicitly in `s4-headless-chrome.md` `## Files` and Task 4.1 — e.g. add `yauzl` (and `@types/yauzl`) to `packages/backend/package.json` and port `zipArchive.ts` + `PreviewBrowser.ts`'s entry validation and `chmod` loop verbatim.

## Minors

### m1. Task 3.3 depends on `mcpBridgeCommand()` from `self-invocation.ts`, which isn't created until Task 3.4

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s3-mcp-drivers.md:30, 113-146`
- **Problem:** Task 3.3 (`s3-mcp-drivers.md:113-131`) implements `acp-driver.ts` using `mcpBridgeCommand()` (`:30`), tests that `opencode`, `kimi`, and non-HTTP agents send the stdio entry (`:119`), runs `bun run typecheck` (`:129`), and commits (`:130`). However, `services/mcp/self-invocation.ts` (`mcpBridgeCommand()`) is not created until Task 3.4 (`:133-146`), so Tasks 3.3 and 3.4 cannot be executed and committed in the listed order.
- **Fix:** Swap Tasks 3.3 and 3.4 so the stdio bridge and `self-invocation.ts` land before driver wiring.

### m2. Section 4 `## Files` omits `packages/backend/src/index.ts` and `api/routes/mcp-routes.ts`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s4-headless-chrome.md:11-22, 86-88`; `s3-mcp-drivers.md:20`; spec `docs/superpowers/specs/2026-12-19-html-render-design.md:95`
- **Code:** `packages/backend/src/config.ts:206-242` (`baseDir` and `dataDir` are separate)
- **Problem:** Section 4 adds required `browser: PreviewBrowser` and `slots: BrowserSlots` fields to `createHtmlRenderService`'s `deps` (`s4-headless-chrome.md:86-88`), which Section 3 calls in `packages/backend/src/index.ts` (`s3-mcp-drivers.md:20`), and registers `htmlPreviewTool` in the MCP route's tool list (`s4-headless-chrome.md:20`). Neither `packages/backend/src/index.ts` nor `packages/backend/src/api/routes/mcp-routes.ts` is listed under Section 4's `## Files`, and `index.ts` isn't explicitly told to pass `createPreviewBrowser({ baseDir: config.baseDir })` (not `config.dataDir`) and `createBrowserSlots(2)`.
- **Fix:** Add `packages/backend/src/index.ts` (wiring `createPreviewBrowser({ baseDir: config.baseDir })` and `createBrowserSlots(2)` into `createHtmlRenderService`) and `packages/backend/src/api/routes/mcp-routes.ts` (adding `htmlPreviewTool(htmlRenderService)`) to `s4-headless-chrome.md` `## Files`.

### m3. `s3-mcp-drivers.md:20` calls `htmlRenderBaselineTheme()` instead of passing the function

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s3-mcp-drivers.md:20` vs `s2-backend-render.md:20, 122, 132`
- **Problem:** `s2-backend-render.md:122` defines `createHtmlRenderService`'s dep as `baselineTheme: () => { dark: HtmlRenderTheme; light: HtmlRenderTheme }` and `:20` defines `htmlRenderBaselineTheme(): { dark: HtmlRenderTheme; light: HtmlRenderTheme }`. `s3-mcp-drivers.md:20` writes `baselineTheme: htmlRenderBaselineTheme()` (invoking it, passing the returned object instead of the function).
- **Fix:** Change `s3-mcp-drivers.md:20` to `baselineTheme: htmlRenderBaselineTheme`.

### m4. Six existing driver tests assert exact `mcpServers: []` or exact Codex `config` without `mcp_servers.taskflow`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s3-mcp-drivers.md:38, 47, 113-131`
- **Code:** `packages/backend/src/services/sdk/__tests__/acp-driver.test.ts:349, 439-443, 771-779, 2159-2167`; `packages/backend/src/services/sdk/__tests__/codex-driver.test.ts:568-578, 1060-1072, 1124-1133`
- **Problem:** `s3-mcp-drivers.md:38` adds required `mcp` to each driver test's `makeStartCtx`. Six existing tests use exact `toEqual` expecting `mcpServers: []` (ACP, including test title at `:349`) or `config: { "shell_environment_policy.set.TASKFLOW_API_TOKEN": "scoped-sdk-agent-token" }` (Codex), so they will fail once `makeStartCtx` supplies `mcp`.
- **Fix:** Note in Task 3.3 to update those six exact assertions (and the `:349` test title) to expect the `taskflow` MCP entry from `makeStartCtx`.

### m5. Stray `htmlRenderTheme` listed in Section 1 `theme.ts`

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s1-shared.md:38` vs `s1-shared.md:97-112`; `docs/superpowers/plans/2026-12-19-html-render.md:38`
- **Problem:** `s1-shared.md:38` lists `htmlRenderTheme` alongside `htmlRenderThemeFromCssVariables` in `theme.ts`, but `## Interfaces` (`:97-112`) and Sections 2–6 only define and import `htmlRenderThemeFromCssVariables`. Exporting `htmlRenderTheme` would violate the index's Global Constraint (`2026-12-19-html-render.md:38`: "nothing exported that nothing imports").
- **Fix:** Remove `htmlRenderTheme` from `s1-shared.md:38` (keep any helper module-private).

### m6. `THIRD_PARTY_LICENSES.md` and mobile `licenses.json` regeneration omitted

- **Plan:** `docs/superpowers/plans/2026-12-19-html-render/s6-mobile.md:9, 81-88`; `s7-verification.md:38-40`
- **Code:** `THIRD_PARTY_LICENSES.md:5-6`; `packages/mobile/scripts/gen-licenses.ts:1-5, 28, 100`; `packages/mobile/src/settings/LicensesScreen.tsx:5`
- **Problem:** Sections 1–6 port ~15 files from t3code `6e8a3394` and Section 6 adds `react-native-webview` to `packages/mobile/package.json`. `THIRD_PARTY_LICENSES.md:5-6` requires listing ported t3code files and regenerating `packages/mobile/src/generated/licenses.json` via `bun packages/mobile/scripts/gen-licenses.ts` after changing mobile dependencies or `THIRD_PARTY_LICENSES.md`, otherwise `react-native-webview` is missing from the iOS app's Open source licenses screen before TestFlight.
- **Fix:** Add a step in Section 6 Task 6.3 (after adding `react-native-webview`) or Section 7 Task 7.1 (before Task 7.3's TestFlight gate) to add the `6e8a3394` ported-files block to `THIRD_PARTY_LICENSES.md` and run `bun packages/mobile/scripts/gen-licenses.ts`.
