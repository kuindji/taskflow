# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22; Codex review: round 1 had 15 findings, 14 fixed in the plan. Kept as planned: the desktop gauge comes from the Lucide-based Pen set, like the other toolbar icons. Round 2 had 11; all fixed except two accepted limits: Antigravity API-key setups show as failed, and a repeated incompatible retry still resets to Projects. Round 3 had 6, all fixed. Round 4 had 5: 4 fixed; declined: hiding an email typed as an account name, since clients already get that name with the settings. Round 5 had 2: 1 fixed, 1 accepted (one rejected request if the socket drops during the first project load; see 4.1). Round 6 had 1, fixed in 1.5 and checked against `index.ts`; no round 7.
- Plan approved by the owner on 2026-12-22, to run as chained Taskflow sessions: Opus implements, Sol or Neon reviews. See `chain.md`.
- Section 1: done 2026-12-22, commits `65e38aca..73425be9`. Sol reviewed it in four rounds; no confirmed P1 or P2 is left. The last one-line fix (`73425be9`) came after round 4 and has a test but no fifth review.
- Section 2: done 2026-12-22, commits `5f1e2295..cc7c3ea3`. Neon reviewed it in three rounds: no production bugs, five weak tests fixed, round 3 clean.
- Section 3: done 2026-12-22, commits `e646f924..a316acd7`. Sol reviewed it in two rounds: one confirmed P2 (Home stayed on Settings after a revoked machine was removed or paired again), fixed. Two declined: the first incompatible handshake resets to Projects (the plan keeps `resetKey`), and the bar's `hitTest` ignores `pointerEvents` on its own host (nothing sets it). iPhone and iPad simulator checks passed.
- Section 4: done 2026-12-22, commits `aefde8ee..c496164f`. Neon reviewed it in two rounds: two P2s (the tab said "Couldn't load limits." or "Reading limits…" while a reconnect was still under way), both fixed; round 2 clean. iPhone simulator checks passed.
- Section 5: done 2026-12-22, commits `2e3dba98..906d6af1`. Sol reviewed the whole plan's diff in four rounds: six P2s or smaller, all confirmed and fixed; round 4 found nothing. Details under "Section 5 results".

**Next step:** none for an agent. The owner tries it. Merging to `main`, a version bump, a push and a TestFlight upload wait until the owner asks. This branch changes native code, so the phone needs a new build.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## Facts

- t3code checkout: `/tmp/t3code-dbaq/src` at `fadb18476218cbc5b8c9d9b9cf0d0000accdb1ae` (deleted in 5.7). If it is gone: shallow-clone `https://github.com/pingdotgg/t3code` into a new empty temporary folder.
- UsageTray source: `~/Projects/usage-tray`. Card pictures: `docs/plans/2026-12-17-usage-tray/evidence/`.
- Verified live on 2026-12-22: Claude `get_usage` through the SDK (3.4 s, weekly 32%), Codex `account/rateLimits/read` (weekly is `primary`, `secondary` null), `agy usage --json`.
- The Claude usage endpoint locks accounts out for up to an hour. Use fixtures while developing; make as few live Claude reads as possible.
- The Claude CLI can answer from its own snapshot without saying so. Accepted in the spec.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Metro started with nohup does not hot-reload: relaunch the app after edits.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Never bring an app to the front while testing. Keep devices muted. Run one simulator at a time and shut it down.

- `bun run lint` checks nothing inside a worktree, because `.oxlintrc.json` ignores `**/.worktrees/`. Lint with a temporary copy without that line: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json; bunx oxlint -c .oxlintrc.tmp.json <paths>; rm .oxlintrc.tmp.json`.
- Tests that fail without this work: `flow-runner` "pauses and marks the action failed if session launch fails" (also on `main`), and now and then the `wiki-index` watcher tests.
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
- The refresh button has a `title`, not the app's tooltip, which would pop up when the popover focuses it on opening.
- The error area is at most 96 px high and scrolls, so many failed accounts can't push the rows out.
- Checked with fake accounts in Journal dark, Journal light and One Dark, and with twelve accounts at 600 px. No live Claude read was made, and the packaged Electron app was not run.

## What Section 3 left for the Limits tab

- Add it in `RootNavigator.tsx`: `screens={{ projects, limits: <LimitsScreen …/>, settings }}`. `HomeTabs` already knows its label and order, its icon is in the native bar, and a tab without a screen isn't drawn. `selected` lives in `HomeRoute`.
- `useTabBarClearance()` is in `navigation/tab-bar-clearance.ts` (62 pt over the bottom inset, checked on iPhone and iPad). `TAB_HEADER` in `ui/tokens.ts` has the header row and title styles both tabs use.
- `HomeSplit` already applies the left and right safe area. Don't add it again inside a tab.

## Deviations in Section 3

- `useTabBarClearance` has its own file: a hook next to a component breaks a lint rule.
- `HomeSplit`'s `onMachines` is now `onSettings`.
- No scratch screen: the bar was checked in the real tab shell.
- `CenterState` (revoked, incompatible) scrolls now. In iPhone landscape it sits in the side column, and the bar covered "Switch machine".
- `GlassPillGroup` is removed, nothing used it any more.
- A new connection after a revoked or incompatible machine selects Projects (`startsConnection`), because the navigator isn't reset there. `HomeSplit` is keyed on the machine id.
- iOS 18 was not checked (5.5). VoiceOver itself was not run; the accessibility tree has the right names and selection, and leaves out the hidden tab.

## Simulator notes from Section 3

- Build with signing on, or the Keychain fails with "A required entitlement is not present": `xcodebuild … -sdk iphonesimulator ARCHS=arm64 CODE_SIGN_IDENTITY=- CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO DEVELOPMENT_TEAM=`. After prebuild and pods, a full build took about two minutes.
- TF iPhone and TF iPad 12.9 have this section's dev build installed. While native code stays the same (Section 4 plans no native change), Metro is enough and no build is needed.
- Load a bundle with `xcrun simctl launch <udid> com.bearingkind.taskflow.dev --initialUrl http://127.0.0.1:8081`. On TF iPhone an old `com.kuindji.taskflow.mobile` app also answers `taskflow://`, so pair by typing the address and code.
- agent-device works on the simulators, including `orientation landscape-left`, `gesture pan` for the resize handle, and dragging the window corner on the iPad.
- Already on `main`, left alone: the project list opens scrolled down by the header's height; the SVG glow and gradients in `Chrome.tsx` keep their old size when their box grows (rotation, wider column), which also cuts the new fade under the bar short until a relaunch; in a small iPad window the system's window buttons cover the start of the title.

## What Section 4 left

- `lib/usage-limits-load.ts` has the loading rules, `lib/limits-view.ts` what the tab says in each state, `limits/` the hook, card and screen. `alerts/alert-preference-store.ts` holds the notification switch.
- `usageStatusLabel` in `@taskflow/shared` is the row's status text for both apps; it was a local function in the desktop card.
- Checked on the iPhone with fake limits: first load, rows in Journal dark and light, pull to refresh, return to the app, failed load, a backend without the request, unreachable, dropped and restarted backend, no agents. Notifications: banner with the switch on, cleared by turning it off, none while off, still off after a relaunch, and the sidebar still marks the request.
- Not checked: the iPad, revoked and incompatible on the Limits tab, a live read, VoiceOver itself (the row labels were read from the accessibility tree), and the reconnect fix `c496164f` in the simulator (unit tests only).

## Deviations in Section 4

- VoiceOver rows also say "as of 16:18", since the row is one element and an old reading would otherwise sound current. An account never read says "no reading yet".
- `isSocketUp` is shared through `connection/useSocketUp.ts`; `SidebarScreen` uses it too.
- "Reconnecting…" stays in the body until the handshake is done, not only until the socket is back.
- The approval in the check was an event sent by the sandbox backend for an idle SDK session, not a real agent asking.

## Notes from Section 4

- Fake limits without live reads: start the backend with `bun --preload <file>`, where a `Bun.plugin` `onLoad` for `packages/backend/src/index.ts` replaces the `registerUsageLimitsHandlers` call with a fake handler. The same hook can pass `server.broadcast` to a small control server, to send events. Use an empty `HOME`, so no CLI is signed in.
- A sandbox restart drops seeded shell sessions; make a new one before testing alerts.
- React Native's `Switch` aligns itself to the top of a row on iOS; set `alignSelf: "center"`.
- agent-device `swipe` takes four numbers now, without a duration.
- Run component tests from the repo root: inside `packages/mobile` they all fail. Two fail on `main` too: `ChatFeed` "keeps expanded full-screen modal open…" and `HtmlRender` "shows title and expand button…".

## After Section 5

- The desktop dialog is now a popover on the sidebar button, on the owner's request: `LimitsButton` in `packages/ui/src/components/limits/LimitsPopover.tsx`. `limitsOpen` is gone from the UI store. Section 2 still describes the dialog.

## Section 5 results

- Licenses: `THIRD_PARTY_LICENSES.md` names the three limit readers and the two native tab bar files. `gen-licenses.ts` changed nothing in `licenses.json`.
- Typecheck passes. The changed files lint clean. `format:check` lists `packages/mobile/src/ui/GlassSurface.test.tsx`, which also needs formatting on `main`; left alone.
- Tests on `906d6af1`, one process per file: 565 of 570 files pass. The other five fail on `main` too: `flow-runner`, `ChatFeed`, `HtmlRender`, TUI `controller`, and `menu-primitives`, which fails only now and then.
- Live comparison: Taskflow at 15:20 and UsageTray at 15:38 on 2026-12-22 both said Claude 37%, Codex 41%, Antigravity 43%. Reset times match to the minute.
- iPhone (iOS 27): all checks in 5.4 pass. iPad: all pass except the gaps below. iOS 18.2: the older full-width system bar works in light and dark, and the content clears it.

Fixed in this section:

- The largest text sizes cut the limits card and the Settings title (`ab059f3e`).
- An account moved to another folder kept the old folder's reading (`155d3082`), then the fix dropped the readings of accounts that hadn't moved (`b9c27972`).
- A refresh cut off by a dropped connection said "Couldn't load limits." (`50fb10aa`).
- Ctrl-C no longer reached version and model probes, because Section 1 had put them in their own process group (`3d320b43`). Only the limits reader still does that.
- A renamed account kept its old name until the next read, and a retry time already past was still shown (`906d6af1`).

Not checked:

- iPad: tapping inside a narrow window, because agent-device's taps don't land there (nor in Apple's Settings), and whether a chat draft survives narrowing the window. The draft did survive tab changes, rotation and a theme change.
- VoiceOver itself, a physical iPhone or iPad, the packaged Electron app, and Windows.
- On iOS 18 the project list was empty once while files were being edited. Two later pairings showed it, one of them after a fresh install. Hot reload is the likely cause, not a proven one.

Seen and left alone: at the largest text size the sidebar's pills are clipped, and long machine names are cut in the sidebar and in Settings.

The test simulators keep saved machines whose sandboxes are gone: two on TF iPhone (ports 47811 and 47812) and two on TF iPad. TF iPad was left in portrait with narrowed Taskflow and Settings windows.
