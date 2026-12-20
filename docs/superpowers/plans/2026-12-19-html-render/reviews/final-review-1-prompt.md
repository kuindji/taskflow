# Final feature correctness review: live pages in chat (`html_render`)

Do not use web search. Work only from this repository (read-only).

## What to review

The whole `html_render` feature, implemented on this branch from base `b89b764d` to `699875b5`. Chat agents get two MCP tools, `html_preview` and `html_render`; a page an agent posts is stored in the session's media store and shown live in the chat transcript in a sandboxed iframe (desktop, `packages/session-ui`, hosted by `packages/ui`) or a `react-native-webview` WebView (iOS app, `packages/mobile`).

- Full diff (docs, lockfiles, generated licenses and `assets.generated.ts` excluded): `.superpowers/sdd/s7/feature.diff`. File list: `.superpowers/sdd/s7/feature.stat`. Read the current files in the tree for context; the diff tells you what changed.
- Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`.
- Plan index (Global Constraints, Shared Interfaces, Review Focus): `docs/superpowers/plans/2026-12-19-html-render.md`. Section files are in `docs/superpowers/plans/2026-12-19-html-render/s1..s7-*.md`.
- Each section already had its own review rounds (`docs/superpowers/plans/2026-12-19-html-render/reviews/s*-triage.md`). Do not repeat findings that a triage already records as rejected or as an accepted residual unless you have new evidence.

## Focus

This is a cross-section review: look for defects that only show up when the pieces meet.

1. Wire types: `SdkToolCallItem.htmlRender`, the `html-render` media resource and `SystemInfo.media.htmlRender` survive every path an item takes (compaction checkpoint, live upserts, `.sdk.jsonl` replay, later upserts that replace an item, history paging) and reach both clients.
2. Render matching: two `html_render` calls in one turn or in parallel each show their own page, never the other's or the same twice, including dropped results and out-of-order completion (backend ledger + every driver: Claude, Codex, Antigravity/ACP).
3. Pages after a backend restart or compaction; session delete removes the session's `html/` folder.
4. Compatibility: clients without the capability never mint render URLs; old clients (no `htmlRender` field handling) see an ordinary tool row; new clients against an old backend show nothing and log no errors.
5. Height feedback loop, theme switch without reload, full screen, URL expiry/recovery, load failure and retry on desktop and iOS.
6. MCP endpoint behaviour: loopback-only, `sdk-agent` token only, requests carrying an `Origin` header refused, 120 s deadline; neither tool triggers an approval prompt in any driver.
7. Local file reads for `path` and inlined images follow the shared reader rules listed in the plan's Global Constraints.
8. Repo rules: no `as any`, reusable types in `packages/shared/src/types/`, nothing exported that nothing imports, no disabled lint rules, no duplicated code where an existing helper fits.

## Report

For each finding: severity (P0 blocker / P1 major / P2 minor / P3 nit), file and line, the concrete input or sequence that goes wrong, and what happens. Prefer few real findings over many speculative ones. End with a one-line verdict: "Clear" if there are no P0/P1 findings, otherwise "Not clear".
