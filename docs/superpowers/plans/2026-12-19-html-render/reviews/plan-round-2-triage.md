# Plan review round 2: triage

Report: `plan-round-2.md` (Sol). 2 blockers, 8 majors, 2 minors. All confirmed against the code: B1, B2, M1, M3 and M4 by Opus; M2, M5–M8 and both minors by a Neon verifier, with the key evidence re-checked by Opus (LegendList deps, `escape.js` `isTrusted`, `isLightColor` threshold, `reportLoadError` guard, Codex `-32601` default, t3code bridge `Accept`).

| # | Verdict | Fold |
|---|---|---|
| B1 same-path snapshots | confirmed | s2 ledger: several untaken same-path entries with different content → null (deviation from t3code); taken ids remembered (≤ 256); reported unknown id → no render. Tests added. |
| B2 compaction drops reference | confirmed (contract, not a new loss) | spec "The transcript item" reworded; s2 end-to-end test split into kept suffix / checkpoint / dropped. Index Review Focus 3 reworded. |
| M1 driver `previous` state | confirmed | s3: per-driver source of `previous`; Codex generalises `toolImagesByItemId` to one retained record; ACP equality compares `htmlRender.renderId`. Per-driver tests. |
| M2 MCP fallback + approval gate | confirmed | s3: SDK fallback `enableJsonResponse: true`, stateless; bridge sends `Accept: application/json, text/event-stream` and decodes JSON or SSE (port `mcpResponsePayloads`); Codex elicitation shape from t3code; ACP replies the advertised `optionId` via `selectAutoApproveOptionId`; tests for both tools. s4 Step 6: live check of both tools on every agent that passed Task 3.5. |
| M3 headless deadlines | confirmed | s4: `AbortSignal` through capture/measure, `browser-slots.ts` abortable semaphore releasing after cleanup; queued/running abort tests. |
| M4 isolation fixtures | confirmed | s4: refusals proven at the refusing layer (CSP vs proxy counter vs interception); s5/s6/s7 expectations follow the owner's CSP decision, `https:` private hosts recorded as known residual. |
| M5 Escape needs real browser | confirmed (no browser runner in repo) | s5: happy-dom keeps props/fragment checks; new `html-render-escape.browser.test.ts` on Section 4's headless Chrome via a test-local CDP client, trusted key and wheel input. |
| M6 fixed heights stale | confirmed | s6: `extraData={contentWidth}`; mocked-LegendList test; Task 6.4 width-change check; index Review Focus 1 cites Task 6.4. |
| M7 mobile theme | confirmed | s6: ConnectionProvider exposes `themeCss = deriveTheme(source).css`; `mobileHtmlRenderTheme(css)` with the shared `isLightColor`; tests for `--chart-1` override and `#808080`. |
| M8 URL recovery | confirmed | s5: `FrozenHtmlRenderUrl` + shared `recoverHtmlRenderUrl` (mintFresh; new URL → replace, same URL → `attempt + 1` remount); `MintedMediaUrl.expiresAt`; s6 uses it for errors and content-process restarts. Section 6 Task 6.3 waits for Task 5.1. |
| m1 contract boundaries | confirmed | s2: 512,000/512,001 chars, prepared bytes > 25 MiB; s3: exact `message`; s4: preview `missingImages`, appearance, width default/clamp. |
| m2 lint exit status, pod LANG | confirmed | handoff lint recipe keeps oxlint's status; s6 `LANG=en_US.UTF-8 pod install`. |
