# Plan review, round 5: live pages in chat (`html_render`)

This is a feature correctness review of an implementation plan, before any code is written. Read-only: do not edit files. No web search: everything you need is in this repo and the local t3code clone.

## What to read

- Spec (owner-approved, the requirements): `docs/superpowers/specs/2026-12-19-html-render-design.md`
- Plan index (Global Constraints, Shared Interfaces, Review Focus): `docs/superpowers/plans/2026-12-19-html-render.md`
- Section files: `docs/superpowers/plans/2026-12-19-html-render/s1-shared.md` through `s7-verification.md`
- Chain protocol and handoff (context on how sections run, one fresh session each): `docs/superpowers/plans/2026-12-19-html-render/chain.md`, `handoff.md`
- The repo it targets is this one (Taskflow): `packages/backend`, `packages/shared`, `packages/session-ui`, `packages/ui`, `packages/mobile`.
- Prior feature it builds on (chat media, TSK-20): `docs/superpowers/plans/2026-12-18-chat-media/00-design.md` ("Wire types") and `docs/superpowers/plans/2026-12-18-chat-media/handoff.md` ("Facts from Sections 1–2").
- The upstream code being ported: a read-only t3code clone at commit `6e8a3394`, at
  `/private/tmp/claude-501/-Users-kuindji-Projects-taskflow--worktrees-mobile-companion-app-plan/b364bfd8-5beb-4e65-8eda-098f3816e2d6/scratchpad/t3code`
  (read it directly; it is outside the working directory).

## Round 5 context

Rounds 1–4 are in `docs/superpowers/plans/2026-12-19-html-render/reviews/` (`plan-round-N.md` + `plan-round-N-triage.md`). All their findings were confirmed and folded (round 4 in the latest commit on this branch). In this round:

- Check each round-4 fix against the code: optional `SessionMedia.viewerOpen` (Section 5) feeding the bridge's `imageOpen`; `readHtmlRenderImageRequest` accepting only `data:image/<subtype>` (Section 1) and whether anything in Sections 5–6 still assumes http(s) image sources; the service now built in `index.ts` by Section 3 (after `mediaStore`, before `createSessionLifecycle`, shared forbidden-roots constant) and Section 2's new `baseline-theme.ts`; the `WebSocketProvider.test.tsx` update in Section 1.
- Then one more fresh pass over the whole plan for anything rounds 1–4 missed that would make an implementer build the wrong thing, get stuck, or ship a defect.
- Two items wait for the owner and are not findings by themselves: the page CSP fetch directives and the spec's Escape wording.
- Don't repeat an earlier finding unless its fix is wrong or incomplete; say which. No style or wording nits. Verify each finding against the code before reporting it.

## What to check

1. **Spec coverage:** every requirement in the spec has a task that implements it and a test that pins it. Name anything missing.
2. **Correctness against this repo:** every file, function, type, hook, service, route and test helper the plan names exists where the plan says (or is clearly marked as new), and the plan's description of how it works matches the code. Check driver wiring, media store/signer, compaction checkpoint, `.sdk.jsonl` replay, item upsert paths, history paging, `SystemInfo`, `forbiddenRoots`, the router principal policy and the mobile feed.
3. **Correctness against t3code:** what the plan says to port matches t3code at `6e8a3394` (file paths, function names, behaviour, guide texts, limits).
4. **Interfaces:** the Shared Interfaces and each section's Interfaces block are consistent across sections; no section uses a name another section doesn't define; dependencies in the Sections table are right.
5. **Isolation rules as specified:** the spec's Anti-goals and the index's Global Constraints (the endpoint's loopback/token/`Origin` rules, the local file rules, the page sandbox header and iframe attributes, signed media URLs). Check each rule has a task that implements it and a test that pins it, and that the plan's implementation matches the rule as written.
6. **Executability:** each section can be done by an implementer in one fresh session with only the handoff, the index and that section; nothing requires a design decision the plan leaves open; tests are concrete enough to write first; verification commands are right for this repo (bun, per-file UI/mobile tests, lint config copy).
7. **Review Focus items:** each of the five is actually pinned by the test the index says.

## Report format

Group findings as **Blockers** (plan cannot be executed or would ship a broken feature), **Majors** (a real gap or wrong fact that will cost a section rework), and **Minors**. For each: the plan file and line, the code or spec file and line that shows the problem, what is wrong, and the fix you suggest. Do not pad; if a category is empty say so.
