# Section 4 triage

## Task 4.1 checkpoint

Sol 6.2 high returned **Clear** at `d18d9622`, no findings to triage. Parent independently installed the real mac-arm64 archive after verifying its pinned SHA-256 and obtained `HeadlessChrome/158.0.8127.88` through CDP fd3/4. Task 4.2 and full-section review pending.

## Task 4.2 and live acceptance

Implementation `f8210b38` preserves two confirmed gates for owner decisions; neither was silently redesigned:

1. Main-frame navigation: parent independently reran the real browser suite, observing the retained failing `headless-chrome.test.ts` assertion (expected original page >=900px, actual800px denied-navigation page). Zero HTTP requests reach the controlled loopback server; profile/process cleanup passes. This is a conflict between the prescribed exact pinned interception and original-page acceptance wording. Owner must choose the behavior before the test or implementation changes.
2. Antigravity preview output: real prompting-mode HTTP call succeeds, has correct screenshot metadata and an offloaded file marker, but no `outputImages`. Offloaded file exists and matches delivered Claude/Codex PNG SHA256. Existing ACP inline-data extraction cannot attach it; requires a defined adapter amendment or explicit deferral. No handshake rejection, so MCP transport fallback is not applicable.

Claude/Codex live preview+render pass with signed PNG GET200, nine heights, no approvals. Antigravity render and tool execution pass with nine heights and no approvals; thumbnail acceptance fails. Full Section4 Sol6.2 review running; consume its completion and triage any additional findings. All test sessions/sandbox stopped. Owner questions are pending; do not chain Section5.

## Round1 verified and owner-resolved continuation

Round1 verdict Changes required at f8210b38. Owner chose support for offloaded previews, an explicit PNG>10MiB tool error, and page preservation without error screenshots where feasible. Plan amendment recorded in Section4. Earlier pending-gate notes are historical.

- Serial measurement finding confirmed against pinned concurrency3. Added failing delayed-font-readiness regression (6.04s timeout), restored3 concurrent tabs, regression passes2.82s. Shared browser process/permit bounds retained.
- Large PNG finding confirmed against maxImageBytes sink guard. Added failing tool-error boundary regression; service now rejects before staging/returning success; exact10MiB passes, +1 returns requested too_large message.
- Navigation gate resolved without relaxing access:204 fulfills canceled other main-frame requests and settles original load after CDP acknowledgement. Retained regression now passes; both local-target and other-page-origin paths retain900px original content with zero local requests. Five real-browser tests pass.
- Antigravity offload transport acceptance remains to implement using server-owned staged PNG/opaque previewId/synchronous verified ACP adoption, per approved plan extension. No provider file-path reads; final live check and Sol6.2 re-review still required.

## Final continuation at b9e84322

All four round1 findings addressed. User-approved registry stages the generated PNG and emits opaque previewId; verified Antigravity claims synchronously into existing tool-image storage, session-bound and digest-deduplicated, without interpreting provider file paths.164 affected tests pass, including109 ACP; root typecheck/scopedlint/format/whitespace pass. All5 parent real-browser tests pass. Final live Claude/Codex/Antigravity prompting HTTP calls each attach PNG served via signedGET200 and nine measured renderheights, no prompts/errors, storedHTMLverified. Allsessionsclosed/sandboxstopped. Re-review round2 at b9e84322 is running; do not chain before consuming verdict.

## Round 2: confirmed inline quota defect

Sol 6.2 returned Changes required at b9e84322; all prior findings are resolved. Parent independently reproduced the remaining defect with a controlled64-byte PNG and quota sufficient for exactly one copy: staging succeeds, inline save/lookup return null, unstaged control saves successfully. Reproduction: ignored `.superpowers/sdd/s4-headless-chrome/quota-repro.ts`.

Correction: inline Claude/Codex previews pass the verified successful previewId into the image sink, which adopts staged bytes only when their digest matches the incoming PNG. This reuses the existing ownership transfer and avoids a second reservation; failed, unrelated, unknown or mismatched outputs retain ordinary storage behavior and cannot consume a sibling's staged preview. Tests must fail before the fix and prove both driver paths retain their thumbnail near quota. No new product choice is required. Implementation/re-review pending.

## Round 2 fix at cec055ea

Confirmed quota defect fixed test-first. New real-driver regressions failed for Claude and both Codex MCP/dynamic calls with capacity for one staged PNG, then passed using the same staged ID and digest-checked ownership transfer. Registry/sink regression independently failed before the fix. No global digest lookup or duplicate reservation; mismatched data cannot consume another staged preview. Parent's controlled sink reproduction now saves and resolves the PNG at the same capacity where the previous code failed.

All 272 tests across seven affected suites pass, including full Claude/Codex/ACP. Root typecheck, scoped lint, format and whitespace pass. Latest real Claude/Codex checks also pass: PNG attachment and signed GET 200, nine render heights, stored HTML, no prompts/errors. Test sessions and sandbox closed. Round 3 Sol 6.2 review pending; no new owner gate.

## Round 3 final verdict

Sol 6.2 high returned **Clear** at `cec055ea`, with no material findings or follow-ups. Independently verified 308 tests across 12 suites, including five real-Chrome tests, plus root typecheck, formatting and whitespace. Reviewer confirmed one-copy quota adoption and mismatch preservation, and verified the recorded live provider results. All previous findings are resolved. Section 4 is complete; proceed to Section 5 under the approved chain.
