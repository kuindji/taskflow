# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22, base `e8c63d42`. Sol reviewed it four times (15, 7, 4, 2 findings). All fixed or, where the plan says so, accepted. The fixes for the last two (repair uses `returnTranscript`; a look needs the launch lock) were not reviewed again: include them in the reviews of 1a and 2.
- Sections 1–5: not started.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained Taskflow sessions. See `chain.md`.

**Next step:** Section 1a (tasks 1.1–1.3). Then 1b (1.4–1.6), 2, 3, 4, 5.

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

## Tell the owner at the end

- Chats open when this ships keep their names.
- Two terminal chats of one agent in one folder, both messaged before either is identified, can't be restored (not Claude, Pi or SDK).
- Terminal Claude waits up to 2 seconds per message for the report hook; normally not noticeable.
- iPad in a narrow Split View reaches Chats as on iPhone.
- A terminal restore that fails within 10 seconds goes back to history with the reason.

## Log
