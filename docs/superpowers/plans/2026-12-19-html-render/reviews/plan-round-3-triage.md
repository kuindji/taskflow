# Plan review round 3: triage

Report: `plan-round-3.md` (Neon). 0 blockers, 4 majors, 2 minors. All six confirmed by Opus against the code (index deps table and parallel claim; t3code `bootstrap.js:108-128` and `base.css` with no `overscroll-behavior`; Section 4 interface block vs t3code `HtmlRender.ts:519-521`; `media-url-cache.test.ts:459,474`, the two mobile fakes, t3code `HtmlRenderFrame.tsx:107-115`; `media-access.test.ts` `START = 1_800_000_000_000`).

| # | Verdict | Fold |
|---|---|---|
| M1 section deps contradict round-2 folds | confirmed | `MintedMediaUrl.expiresAt` and `recoverHtmlRenderUrl` move to Section 1 (new Task 1.3), so Sections 5 and 6 still share no files. Index: Section 5 depends on 4 (headless Chrome for the Escape test); order of 5 and 6 doesn't matter. |
| M2 contain-scroll wheel assertion | confirmed | s5: the real-browser case ports t3code's `scrollIntoView` test (`BrowserDocumentFrame.browser.test.tsx:313-404`); wheel scrolling deliberately isn't trapped. |
| M3 Section 4 interfaces | confirmed | `executable(signal?)`, `measureHtmlHeights` takes `theme` (dark baseline with `HTML_RENDER_MEASURE_FONTS`), `captureHtmlScreenshot` takes `onProxyRefused`. |
| M4 expiresAt fallout, null current, inline reload | confirmed | Section 1 lists the three cache-test assertions and both mobile fakes; `recoverHtmlRenderUrl` accepts `current: null`; desktop full-screen open mints a fresh URL for the dialog only and never touches the inline frame. Test moved to Task 5.2's `HtmlRenderFrame.test.tsx`. |
| m1 `#t3-theme` id rename | confirmed | s1 names the `getElementById("t3-theme")` rename and why; Task 1.2 asserts the generated asset has `taskflow-theme` and no `t3-`. |
| m2 bucket boundary | confirmed | s2: `exp = (floor(t / 30 min) + 1) * 30 min` (deviation from t3code's `ceil`); test starts on a boundary and adds a bucket-edge case. |

Also changed (owner, 2026-12-19): `chain.md` Opus steps run on Claude, not AGY; plan reviews from round 3 on are Neon's.
