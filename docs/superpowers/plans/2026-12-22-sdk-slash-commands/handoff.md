# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22. Sections 1–5: not started.

**Next step:** owner approval of the plan, then Section 1.

## Facts

- Codex message order for compact, review, stop and skills was recorded live; it is at the top of Section 2.
- `oxlint` does nothing in a worktree. From the worktree root: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- `mock.module` leaks between test files: run React component tests one file per process.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Kimi is logged out on this Mac.
- Never bring an app to the front while testing. One simulator at a time.
- Run independent checks in parallel in one call.
- Another plan (provider limits and main tabs) is being built on `main` and touches mobile files; expect a merge there.

## Log
