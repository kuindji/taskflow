# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22; Codex review: round 1 had 15 findings, 14 fixed in the plan. Kept as planned: the desktop gauge comes from the Lucide-based Pen set, like the other toolbar icons. Round 2 had 11; all fixed except two accepted limits: Antigravity API-key setups show as failed, and a repeated incompatible retry still resets to Projects. Round 3 had 6, all fixed. Round 4 had 5: 4 fixed; declined: hiding an email typed as an account name, since clients already get that name with the settings. Round 5 had 2: 1 fixed, 1 accepted (one rejected request if the socket drops during the first project load; see 4.1). Round 6 had 1, fixed in 1.5 and checked against `index.ts`; no round 7.
- Plan approved by the owner on 2026-12-22, to run as chained Taskflow sessions: Opus implements, Sol or Neon reviews. See `chain.md`.
- Section 1: done 2026-12-22, commits `65e38aca..73425be9`. Sol reviewed it in four rounds; no confirmed P1 or P2 is left. The last one-line fix (`73425be9`) came after round 4 and has a test but no fifth review.
- Section 2: done 2026-12-22, commits `5f1e2295..cc7c3ea3`. Neon reviewed it in three rounds: no production bugs, five weak tests fixed, round 3 clean.
- Sections 3–5: not started.

**Next step:** Section 3.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## Facts

- t3code checkout: `/tmp/t3code-dbaq/src` at `fadb18476218cbc5b8c9d9b9cf0d0000accdb1ae` (711 MB, deleted in 5.7). If it is gone: shallow-clone `https://github.com/pingdotgg/t3code` into a new empty temporary folder.
- UsageTray source: `~/Projects/usage-tray`. Card pictures: `docs/plans/2026-12-17-usage-tray/evidence/`.
- Verified live on 2026-12-22: Claude `get_usage` through the SDK (3.4 s, weekly 32%), Codex `account/rateLimits/read` (weekly is `primary`, `secondary` null), `agy usage --json`.
- Another session was changing mobile and session-ui files on 2026-12-22, uncommitted. See the note at the top of Section 3, and stage by file name.
- The Claude usage endpoint locks accounts out for up to an hour. Use fixtures while developing; make as few live Claude reads as possible.
- The Claude CLI can answer from its own snapshot without saying so. Accepted in the spec.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Metro started with nohup does not hot-reload: relaunch the app after edits.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. Keep devices muted. Run one simulator at a time and shut it down.

- `bun run lint` checks nothing inside a worktree, because `.oxlintrc.json` ignores `**/.worktrees/`. Lint with a temporary copy without that line: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json; bunx oxlint -c .oxlintrc.tmp.json <paths>; rm .oxlintrc.tmp.json`.
- Tests that fail without this work: `flow-runner` "pauses and marks the action failed if session launch fails" (also on `main`), and now and then the `wiki-index` watcher tests.
- Section 3's gate: the other session's mobile changes are no longer uncommitted (`main` was clean at `e8c63d42`, this branch's base).
- `sim-tab-store.test.ts` "atomic rekey…" fails when all of `packages/ui/src/stores` runs in one `bun test`, also without this work's store test, and passes alone.
- Desktop UI looks can be checked without a window or a live read: headless Chrome (`--headless=new`, own `--user-data-dir`) over CDP, with `fetchUsageLimits` replaced through `import('/src/stores/usage-limits-store.ts')` in the page.

## What Section 1 left for the clients

- Request `MSG.USAGE_LIMITS_GET`, payload `{}`, response `UsageLimitsResponse`. Everything is exported from `@taskflow/shared`; `UsageMeter` is not exported yet, export it if a component needs the name.
- Error messages: "Not signed in", "Couldn't read limits", "Update Antigravity to 1.5.22 or newer". `readAt` is also set when `weekly` is null after a good read.
- An account that is moved or deleted while its read runs is left out of that response.
- A real answer takes about 3.5 s. Live values on 2026-12-22 matched UsageTray's reset times and percentages.

## Deviations in Section 1

- `captureCliOutput` got `waitForExit`: only the limits reader stops what a finished command left running.
- `stopProbeTree` also waits for the child's own exit, within the same second: macOS answers EPERM for a group of unreaped processes.
- `SIGINT`/`SIGTERM` handlers are installed before the server listens, so an early stop also stops running reads.
- "Not signed in" keeps the count of failed Claude reads; only a good reading resets it.
- Helpers shared by the readers are in `usage-limits/result.ts`.
- Declined in review: passing the resolved folder to the CLI (Claude names its Keychain login after the exact path), an orphan scan on Windows, and a `SIGHUP` handler (it would undo `nohup`). Windows was not tested on a real machine.
- An account whose home folder can't be looked up (a stalled drive) has no row until the folder answers. A missing folder still gets one.

## What Section 2 left for the mobile card

- `packages/ui/src/components/limits/WeeklyLimitsCard.tsx` is the card to match. "No weekly limit" shows only when `readAt` is set; see the deviation below. Section 4's card should do the same.
- `packages/ui/src/lib/test-ws-server.ts`: a rejected promise now answers with its error while the socket stays open.

## Deviations in Section 2

- "No weekly limit" appears only after a good read said so. The section says "otherwise", but an account whose first read failed would then claim something nobody read; it shows "—", an empty second line and the error line above.
- Past day marks use `muted-foreground`: `muted` is the track's own colour, so they would vanish on it.
- "Offline" comes from the primary's socket (`useWsStatus`), because the browser dev renderer has no machine rows.
- The refresh button has a `title`, not the app's tooltip, which would pop up when the dialog focuses it on opening.
- The error area is at most 96 px high and scrolls, so many failed accounts can't push the rows out.
- Checked with fake accounts in Journal dark, Journal light and One Dark, and with twelve accounts at 600 px. No live Claude read was made, and the packaged Electron app was not run.

## Log
