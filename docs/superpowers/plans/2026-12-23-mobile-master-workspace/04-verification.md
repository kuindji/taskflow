# Verification

1. `bun test` from the repo root for the touched backend, shared, mobile-core and mobile files (UI component tests one file at a time), plus typecheck in the four packages. Oxlint with a config copy, because it ignores worktrees. `bun fmt` on touched paths only. Compare failures with `main` before calling any of them old.
2. By hand, with a sandbox backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`), `dev-seed.ts`, `dev-pair.ts` and one simulator at a time:
   - iPhone: start an agent in master, get a reply, close it and read the text; resume one after a backend restart; an approval alert opens the right session.
   - iPad: the same row selects, tabs work, and there is no Chats button.
   - Unpair while a master chat is open: the app goes to its revoked screen.
   - The new app against a backend from `main`: everything loads, without the master row.
3. Codex review of the whole diff (`gpt-6.2-sol`), with each finding checked before it is fixed.
4. Shut the simulator down and delete its build and sandbox data. Log commits in Taskflow and TaskTray, write the handoff, set TSK-58 to "In review".

Merging, pushing, the version bump and TestFlight wait for the owner. The phone needs both a new desktop build and a new app build.
