# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22. Codex review round 1: 11 findings, all confirmed and fixed. Round 2: 7 findings, all confirmed and fixed. A live probe corrected one: Codex sends no `thread/settings/updated` when nothing changed, so the review gate compares with the last reported settings instead of always waiting. Round 3: 5 findings, all confirmed and fixed; among them the sandbox check, which now compares the whole policy. Round 4: 2 findings, both confirmed and fixed. Round 5 (last change only): 3 findings, all caused by a special deadline for compact. The deadline is gone: compact waits like an ordinary `turn/start`. No round 6, since this removed code paths and added none.
- Section 1: done, commits `c986b4e7`..`5839d9d4`. Codex review, 4 rounds: 5 findings confirmed and fixed (closing session, unsendable names, Kimi names its parser misreads, Claude names listed twice, Kimi built-ins shadowed by a skill). One left as is: right after a Claude crash, while its process cleanup is pending, the list still answers; every prompt is refused then anyway.
- Sections 2–5: not started.

- Plan approved by the owner on 2026-12-22, to run as chained Taskflow sessions: Opus implements, Sol reviews.

**Next step:** Section 2.

## From Section 1

- `sdk/sdk-commands.ts` has `toSdkCommand`, `parseSlashCommand`, `isRootPathProse` and `isSendableCommandName` (false for blank names and names led by whitespace or a slash; filter Codex skill names with it). `COMMAND_DESCRIPTION_MAX` is not exported, because nothing else needs it.
- `SdkSessionManager.listCommands` also answers `SDK session not found` while the session is closing.
- A driver implements `listCommands` on its handle and just returns its current list; authorization and the closed/replaced checks are the manager's.
- Claude names listed twice show once, as the built-in. Kimi names its own slash parser would misread, and Kimi built-ins hidden by a skill of the same name, are left out.
- `FakeSdkHandle.commands` in `packages/backend/tests/fake-sdk.ts` sets what a fake session lists.

## Facts

- Backend tests that fail without this work: `flow-runner.test.ts` "pauses and marks the action failed if session launch fails"; `stdio-bridge.test.ts` "bridge subcommand exchanges messages" when run from `packages/backend` (passes from the repo root); `platform.test.ts` "starts and stops an isolated backend" about 1 run in 6, a race between the port file and the SIGTERM handler.
- The full backend suite takes about 3 minutes in one process. Four parallel processes next to a Codex review overload the Mac and cause 5-second timeouts; use two.
- Codex message order for compact, review, stop and skills was recorded live; it is at the top of Section 2.
- `oxlint` does nothing in a worktree. From the worktree root: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- `mock.module` leaks between test files: run React component tests one file per process.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Out of scope, not checked further: ordinary Codex turns pick the approvals reviewer from the chat's own setting only, so a resumed session with an inherited `on-request` policy may leave Codex's account reviewer in charge. `/review` handles it; ordinary turns are unchanged.
- A driver exit (`onExit`, also after force stop) removes the session and deletes its transcript. Never use it as error recovery.
- Kimi is logged out on this Mac.
- Never bring an app to the front while testing. One simulator at a time.
- Run independent checks in parallel in one call.
- Another plan (provider limits and main tabs) is being built on `main` and touches mobile files; expect a merge there.

## Log
