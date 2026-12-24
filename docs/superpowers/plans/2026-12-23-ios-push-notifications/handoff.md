# Handoff

## Status

- Spec approved by the owner on 2026-12-23.
- Plan written on 2026-12-23. Codex review round 1: 1 P1, 10 P2, 3 P3, all confirmed and fixed. Declined: refusing `action run` from an agent whose token was revoked meanwhile (the setting grants nothing; that route's access rules aren't part of this work). Round 2: no P1, 6 P2, 2 P3; all fixed except one accepted limit: a chat moved into a subtask or switched off within milliseconds of a send may still notify once, because closing that gap would mean holding the chat's queue while sending.  Round 3: no P1, 3 P2, all fixed; not reviewed again.
- Plan approved by the owner on 2026-12-23, to run as chained Taskflow sessions: Opus implements, Neon reviews. See `chain.md`.
- **Section 1 done** (2026-12-23): `9158de10` shared rule and wording, `b06a485a` the setting on a chat, `79159422` chained chats copy it. Neon round 1: no P1 or P2.
- **Section 2 done** (2026-12-23): `11c72edb` the key in the Keychain, `47f78401` sending to Apple. Neon round 1: no P1 or P2. Checked for real: set, read, replace and remove in the login keychain without a prompt, and a compiled binary gets Apple's 403 from the sandbox host.

- **Section 3 done** (2026-12-23): `0c8058fb` phones register, `b14b17db` the chat manager reports, `1e0d5cff` when to send, `1a130c74` desktop requests. Neon round 1: no P1 or P2. Checked for real in a sandboxed backend: a phone registered, `push-key:test` with a made-up key got Apple's refusal, the phone was told, and the key left no trace after removal.
- **Section 4 done** (2026-12-23): `5568f27d` push key in Settings, `eca3c7d5` the setting in session options, `8016279c` review fix. Neon round 1: one P2, fixed; round 2: no P1 or P2. Checked in headless Chrome against a sandboxed backend, light and dark: a refused ID, saving, testing (no phone registered) and removing a made-up key, and a chat switched to On and back.

- **Section 5 done** (2026-12-23): `87a96e95` the three switches, `e3445b7d` the banner follows them, `02319839` the setting in the phone's session options. Neon round 1: no P1 or P2. Looked at in the simulator during Section 6: the rows in Settings and the sheet's Notifications section are fine.

- **Section 6 done** (2026-12-23): `4840230e` the native parts, `318e72c9` permission, registration and the status line, `35142e5a` taps and one alert per request. Neon round 1: two P2, one fixed (a token read that never ends held up every later sync), one declined (the push provider lives as long as the app, so it needs no disposal); round 2: no P1 or P2. A signed device build has `aps-environment = development` for `com.bearingkind.taskflow.dev`, so the push capability gate is passed. Checked on an iOS 18.2 simulator with `simctl push`: iOS's question and the status line; a tap with the app closed, in the background and open; a real request with the app open gave one banner in total; a push for an unknown request showed; opening a chat cleared its notifications.

- **Task 7.1 done** (2026-12-23), no code changed. Type checks, lint and formatting: no errors. Tests, one process per file: 638 of 644 files pass; none of the six failures comes from this branch (see Facts). Neon reviewed the whole branch twice in parallel, once from the Mac's side and once from the phone's: no P1 or P2 in either. With a generated key in a sandboxed backend, the key was in no file, log, response, event or process argument, and nothing was left in the Keychain; the branch's history holds no real key.

- **Task 7.2 done** (2026-12-24) on an iPhone 15 Pro with iOS 27.2.1 and a real sandbox key: every case in `07-verification.md` passed, including a permission request on the locked phone (seen by the owner). `05c90fe6`: `parsePushData` reads only `request.trigger.payload.taskflow`, the one place a real push has our data. Neon round 1: no P1 or P2. The app's own banner, with the app open on the same machine, was not caught in a screenshot; the log shows the push arrived and iOS kept it hidden, which happens only after that banner. The test app, backends, key in the Keychain and build output are removed.

- **Merged with `main`** (2026-12-24), at the owner's request. Notifications now also cover what `main` added: key requests (`request_secret`) and chats in the master workspace. All type checks and lint pass; of 699 test files only `controller.test.ts` still fails when repeated, as it does on `main`. Neon on the merge: no P1 or P2. The new cases weren't tried on a phone.

**Next step:** none for an agent until the owner asks. Theirs to ask for: version bump, push, and the TestFlight upload, which first needs the `aps-environment` check in `testflight.ts` (Task 7.3).

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## From Section 1

- `sessionAlertText` calls a session that isn't an agent (shell, editor) "Terminal".
- `SESSION_SET_NOTIFICATIONS` works on open chats only, like a rename; a chat in history answers `Session not found`.
- Beyond the plan: a change another Taskflow instance makes while a chat moves or closes is kept too (`changesSince`, before `renameSince`). `renameSession` and `setSessionNotifications` share `changeListedSession`.
- `taskflow-cli action run` (shell) now prints the API's error text and exits 1, as `agent run` does.

## From Section 2

- `services/push/push-key-store.ts`: `read()` throws when the Keychain refuses; `status()` never throws. `PushKey` is the shared `PushKeySetPayload`. `set()` checks and tidies the IDs and the file, but expects strings: the handler must check the payload's types.
- All its error messages are written for people and safe to show. They never hold the key.
- `services/push/apns-client.ts`: `send()` never throws. After `dispose()` it answers `not-wanted`. Call `keyChanged()` after `set` and `remove`.
- The client doesn't check `token` or `bundleId`. A value that can't be a header ends as "Couldn't reach Apple's push service", so check both at registration (Section 3).
- A collapse ID over 64 bytes is sent as its SHA-256.
- `captureCliOutput` (`cli-probe.ts`) takes a `stdin` text now.

## From Section 3

- `MOBILE_PUSH_REGISTER` answers `key: "set"` with the Keychain's message in `lastError` when a key can't be read, so the phone doesn't say there is none.
- Its validation error is `Invalid notification settings`; an incomplete `PUSH_KEY_SET` gets `A push key needs its file, key ID and team ID`. Tokens are stored in lower case.
- `MobileAuthService.lastPushError(id)` is new beside the planned methods. `createPushNotifier` also takes an optional `now`.
- `PUSH_TEST` works while Mobile Access is off; the desktop shows the button only while it is on. A phone removed during the test gets `It is no longer registered.`
- `ApnsMessage` extends the shared `PushRegistration`.
- A token that changes while the connection opens stops that send; a retry uses the new one.

## From Section 4

- The desktop's `Tab` has `notifications`, copied from the chat's `SessionRef` like `restoreError`. The pane reads it there because the desktop keeps no other record of chats in the master workspace.
- `notifications.onChange` may return a promise; `SdkSessionView` shows its failure as the chat's action error. The type is `SdkChatNotifications` in `SdkComposer.tsx`.
- Effort, Permissions and Notifications in the composer share `SegmentedChoices`.
- `PushKeyRow` reads the file only while saving and also has a state for a Keychain that refuses (`Try again`, `Replace`, `Remove`). It has its own layout instead of `SettingRow`, whose label is a single line.
- An older remote machine with Mobile Access on shows the option, and choosing gives its `No handler for message type` error.

## From Section 5

- `alertSettings` (`alerts/alert-settings-store.ts`) has `get`, `isLoaded`, `subscribe`, `load`, `set(patch)`. `get()` is the same object until something changes. A failed read gives the defaults. Its type isn't exported.
- `hasChatSetToNotify(projects, tasks)` in `lib/session-lookup.ts` says whether any loaded chat is set to On, subtask chats included.
- The detector has a new `wants(alert)`: whether the settings still want an alert that is showing. The provider asks it when a switch changes.
- Switching notifications off and on again within the settle time (750 ms) no longer swallows a banner: the settings count only when it is due.
- `isUnsupportedRequest(error, type)` in `@taskflow/shared` recognises an older Mac.
- Desktop and phone share the options through `CHAT_NOTIFICATION_OPTIONS` and its two converters in `session-ui`.
- `SessionMenuButton.test.tsx` uses the real sheet now.

## From Section 6

Different from the plan:

- `loadInitialData` and `reloadData` return nothing new. The mobile store counts loads that brought projects and tasks (`listLoads`), because a reconnect's load has to count for a waiting tap too. `app-connection.ts` is unchanged.
- A token read that iOS leaves open counts as unavailable after 10 s, and registers when it ends.
- Without a token the Mac gets `registration: null` with the switches. A failed read therefore stops pushes until the next connection or return to the app.
- No environment on a real device means `production`: `expo-application` reads it from `embedded.mobileprovision`, which TestFlight builds lack. A simulator is recognised by `expo-device`.
- A tap for another machine is dropped while a sheet is busy, because switching would lose what is being sent.

Good to know:

- A push straight from Apple has our object in `request.trigger.payload.taskflow`, and `content.data` is null. Confirmed with real ones: tapped, received with the app open, and in iOS's list.
- `shownAlerts` hides a push only after its banner and a banner only after its push. The same push twice shows twice; Apple's collapse ID merges those.
- On the iOS 27.0 simulator `getNotificationSettings` never answered, also in a bare app without our code, so there was no question and no status line. Use an iOS 18.2 simulator. On a real iPhone with iOS 27.2.1 both work.
- agent-device brings the app it is bound to forward before a tap. To tap a notification from the home screen, bind it to `com.apple.springboard`.
- A development build reopens the last bundle URL. Check that it is your Metro's port: another worktree may be running one.
- `install-device.ts --build-only` builds and signs without a device.

## From Section 7

- Apple's keys limited to topics work for one environment only, sandbox or production. The test key (`99T35SK4NZ`) is sandbox and `com.bearingkind.taskflow.dev` only, so the TestFlight build needs another key: production, for `com.bearingkind.taskflow`. A key for all topics can cover both.
- `PushKeyRow`'s hint says to create a key for all topics; a limited one works too.
- agent-device 0.21.13 and 0.22.11 can fail on physical devices with Xcode 27.3: `devicectl list devices` takes about 7 s and their limit is 8 s. A longer limit fixed it. Tapping a banner is a race on a busy Mac; tap it in Notification Center instead.
- A registered dev server can be stopped from Taskflow's list at any time. Don't register a backend a long check depends on.

## Facts

- Run backend tests with `--timeout 30000`: the first one in a file starts the login shell, which takes 4 to 8 s here, and the default limit is 5 s.
- Also failing without this work: `packages/tui/src/sessions/controller.test.ts` ("returns to interrupted after a failed resume"). `wiki-index.test.ts` times out now and then on a busy Mac, with or without this work.
- Failing before this work too: `flow-runner.test.ts` (startFlow, "pauses and marks the action failed"), `stdio-bridge.test.ts` (backend bridge subcommand), `ChatFeed.test.tsx` (full-screen modal), `HtmlRender.test.tsx` (expand button), `SdkSessionPane.drafts.test.tsx` ("an image the message can't take"). Process and timing tests also fail when the Mac is busy (`editor-resolver`, `usage-limits-readers`; the latter also when the owner's Taskflow reads limits at that moment); run those files alone.
- `bun fmt` on a folder also changes files you didn't touch: pass file names.
- Checked on 2026-12-23: Bun 1.5.0 reaches `api.sandbox.push.apple.com` with `node:http2` (`403 MissingProviderToken` for a dummy request), also in a compiled binary.
- `startedBySessionId` is kept in memory only and carries phone permissions with it. Don't reuse it for the setting.
- A resumed session gets a new `SessionRef` in two places in `session-lifecycle.ts` (SDK and CLI); `keepChanges` merges what changed meanwhile.
- The phone's token is `<pairing id>.<secret>`. The id isn't secret; the backend calls it `mobileSessionId`.
- `bun.lock` had an unrelated version line changed before this work.
- `bun run lint` checks nothing inside a worktree. Use a copy of the config: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json; bunx oxlint -c .oxlintrc.tmp.json <paths>; rm .oxlintrc.tmp.json`.
- `mock.module` leaks between test files: run React component tests one file at a time.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Never switch Mobile Access on in a sandboxed backend: it runs the real `tailscale serve`. For desktop checks, rewrite `"mobileAccess":{"enabled":false` in the page's WebSocket (Playwright `routeWebSocket`). Playwright is in `~/.bun/install/global/node_modules`, with `channel: "chrome"`.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Never bring an app to the front while testing. Keep devices muted. One simulator at a time, shut down afterwards.
