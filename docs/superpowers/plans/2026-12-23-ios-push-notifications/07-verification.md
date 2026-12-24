# Section 7: Verification

### Task 7.1: Whole branch

- [x] Run each package's tests and type checks, and lint with the worktree copy of the config (see the handoff). Compare failures with `main`.
- [x] Neon reviews the whole branch (see `chain.md`). Verify every finding, fix, and repeat until a round has no confirmed P1 or P2.
- [x] Search the diff, the backend log and the data folder of a sandboxed run with a generated key for the key's text and base64. Expected: nothing.

### Task 7.2: On the iPhone, with the owner's key

The owner first creates the key: developer.apple.com → Certificates, Identifiers & Profiles → Keys → + → Apple Push Notifications service → Sandbox & Production, Team Scoped (All Topics). The `.p8` downloads only once. They enter it in Settings → Mobile Access of the sandboxed desktop themselves; an agent never reads the file.

- [x] Install a development build (`com.bearingkind.taskflow.dev`) through `install-device.ts` and pair it with a sandboxed backend. Keep the phone muted.
- [x] `Send test` says `sent` and the notification arrives.
- [x] Permission request with the phone locked.
- [x] Everything off, one chat On, and a chat it starts with `taskflow-cli agent run`: both notify; a third chat doesn't.
- [x] Show notifications on, one chat Off: it stays quiet.
- [x] A finished turn: quiet by default; notifies with the third switch on.
- [x] A request answered on the desktop at once: nothing arrives.
- [x] Log one received notification's raw object in the development build, and keep only the place `parsePushData` really needs.
- [x] Tap with the app closed; tap for the other paired machine; app open on the same machine (banner only) and on another (system notification).
- [x] Revoke the phone: nothing arrives any more.
- [x] Remove the test app, sandboxes and build output.

### Task 7.3: Hand over

- [x] Update the handoff, TaskTray (status In review, never Done) and the Taskflow log.
- [ ] When the owner asks for the TestFlight upload: before exporting, `codesign -d --entitlements -` on the app inside the archive must show `aps-environment` for `com.bearingkind.taskflow`. Add that check to `testflight.ts`, so an upload without it fails.
- [ ] Leave to the owner: merge, version bump, TestFlight upload, and entering the key in their real Taskflow. The TestFlight build uses the production service, so its first real notification is their check.
