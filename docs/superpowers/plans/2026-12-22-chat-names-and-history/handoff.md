# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22, base `e8c63d42`. Codex review round 1: 15 findings, all confirmed in the code and fixed in the plan. Round 2: 7 findings, fixed; one in part (a terminal restore answers `resumed` at start and may fall back within 10 seconds, on purpose). Round 3: 4 findings; three fixed, the cross-instance one narrowed and its rest accepted (2.1, "Not covered"). Round 4: running.
- Sections 1–5: not started.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained Taskflow sessions. See `chain.md`.

**Next step:** finish the Codex review of the plan, then Section 1.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Facts

- `session-logs`, `sdk-media` and `sessions` are per instance (`config.ts`), but `tasks/` and `projects.json` are shared between instances. A `SessionRef` belongs to its `instance`.
- `ptyManager.close` forgets the session at once; the process exit, and so `onExit`, comes later.
- `TrayStateTracker` turns any terminal output into `working`, start-up output included.
- The SDK Claude driver rejects at start when the conversation is gone ("No conversation found with session ID"). The CLI starts, prints it and exits.
- `MSG.SESSION_RENAME` exists on every client and already persists the label.
- Hooks reference: https://code.claude.com/docs/en/hooks. `SessionStart` takes only command and MCP-tool hooks; its `source` is `startup`, `resume`, `clear`, `compact` or `fork`. Stdout of both hooks goes into Claude's context.
- The owner mostly uses Claude in SDK mode.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend. Register dev servers with `taskflow-cli devserver add`.
- Lint in this worktree: `.oxlintrc.json` ignores `**/.worktrees/`, so plain `oxlint` checks nothing here. Lint with a copy of the config without that line, and don't commit the copy.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. One simulator at a time; shut it down after.

## Log
