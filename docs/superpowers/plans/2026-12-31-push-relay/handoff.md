# Handoff: push relay

**Next step:** the last check on the owner's iPhone with the TestFlight build: one permission alert with the phone locked, and Approve, from a computer without a push key (the owner's Mac has one, so it never uses the relay).

## Done

- 2026-12-31: spec and plan approved by the owner. Plan reviewed in three rounds (Codex, Neon, Codex), every confirmed finding worked in. The third round's only finding (`setReadyEpoch(0)` missing in `remove`) was fixed after it and not reviewed again.
- 2026-12-31: Section 1. Commits 7d932cc0 (contract), 58b78088 (challenge), c9b73b31 (tickets), 137b34d7 (App Attest), eb4f0705 (review follow-ups). Neon's review at level 2: clear, with follow-ups. The useful ones are in the last commit, which was not reviewed again.
- 2026-12-31: Section 2. Commits 5f2229db (Apple's answers shared), 982f5080 (signing), 953004d5 (sending, tickets), d18220a6 (routes, config, deploy script, README), 6ed5f2f9 (review fixes). Two rounds at level 2: Codex wanted changes, Neon was clear on the fixes. Nothing is deployed.
- 2026-12-31: Section 3. Commits 426382da (registration), cb892c1c (encryption, relay client), 8a8d9159 (route choice), 052a95ea (desktop settings), f1a49cf8 (review fixes). Two rounds at level 1: Codex wanted changes, Neon was clear on the fixes. Nothing was sent through a real relay.
- 2026-12-31: Section 4. Commits 62147802 (decryption), b58ec4a4 (extension, config plugin), 7d869e4d (signing check), c5a827b2 (review fix). Two rounds at level 1: Codex wanted changes, Neon was clear on the fix. iOS starting the extension is not proven yet (see Facts).
- 2026-12-31: Section 5. Commits 36186ebe (storage), 87fb1d6b (getting and renewing), 22306cd0 (review fixes), and one small fix after the second review (the status after a switch), which was not reviewed again. Two rounds at level 1: Codex wanted changes, Neon was clear on the fixes. No ticket was requested from a real relay. The next review is Codex's turn, usage permitting.
- 2026-12-31: 6.1, the final review of the whole change. Codex, level 2 for the relay and level 1 for the rest, wanted changes; nothing blocking was in the relay. Fixed in f0b7dfe4 (a machine removed during its re-pair kept its earlier pairing and message key), 92c0b8b2 (a push key removed during the look-ups was still used) and 66959fe0 (device tokens of odd length). Neon's second round found three more edge cases, fixed in 99825d88 and 301ef5c0 and not reviewed again: they needed a failed Keychain write or two codes within milliseconds, so they weren't counted as blocking. The history from 5a15b654 to ff635240 and the fixes hold no secret, account ID or real token.
- 2026-12-31: 6.2 except the CPU check. With the owner's go-ahead, `taskflow-push-dev` is live at `https://taskflow-push-dev.bearingkind.workers.dev` with all four secrets. It reuses the owner's sandbox key for `com.bearingkind.taskflow.dev`; Apple's sandbox accepts it. From outside: a challenge works, a made-up ticket gives `bad-ticket`, a made-up proof 403, malformed 400, too large 413, and 7 of 15 fast challenge requests got 429. No real ticket was issued yet, so signing on the deployed Worker is unproven.
- 2026-12-31: the CPU check of 6.2 and most of 6.3, on the iPhone 15 Pro with a Release build of the dev app and a sandboxed backend. No code changed. The relay accepted the first real App Attest proof, and iOS starts the extension: full text, Approve with the app closed, tap, replacing and clearing all work. An unpaired phone shows the general text without a banner. With a push key the computer never uses the relay, also when Apple refuses the key; without it the relay is back, after opening the app once if there was no ticket yet. The key was a throwaway one, so only the route was tested. With the owner's OK the dev sealing secret was replaced: about 10 seconds later the old ticket was refused, opening the app brought a new one, and the next alert replaced the earlier one. Three alerts around 12:00 local, a 40-minute step, all arrived.
- 2026-12-31: `taskflow-push` is live at `https://taskflow-push.bearingkind.com` with the owner's approval and all four secrets. The owner chose to share the production key their Mac uses, so revoking it stops both. Apple accepts it for `com.bearingkind.taskflow` (a made-up device gave `BadDeviceToken`). From outside: a challenge works, a made-up ticket gives `bad-ticket`, a made-up proof 403, malformed 400, too large 413. The rate limit let the first 15 fast requests through, then refused 62 of 72 over about 20 seconds. No real ticket was issued there yet.
- 2026-12-31: released at the owner's word, together with TSK-119 and TSK-120. Desktop 0.21.11 (Mac arm64 and x64, Linux) is published, and the phone build went to TestFlight at 13:51 local. `testflight.ts` passed its signing check on the archive.
- 2026-12-31: the rate limiting rule is live, added in the dashboard after the owner signed in. Free plan: one rule per domain, no hostname, 10 seconds only, so it matches the relay's three paths on all of `bearingkind.com`. No other site there uses them. In a burst of 160 requests the rule blocked 30 with Cloudflare's own 429 page; 12 seconds later requests reached the relay again.

## Facts

- A deployed Worker reaches both of Apple's push hosts (12 of 12 requests). Local `wrangler dev` can't. In a Worker, `fetch` with `redirect: "error"` throws before sending; use `"manual"`.
- The Wrangler login on this Mac reaches several accounts, some of other people. Always set `CLOUDFLARE_ACCOUNT_ID` to the one named BearingKind (`bunx wrangler whoami`).
- `taskflow-push.bearingkind.com` was free in DNS. Not checked: that the zone is in the BearingKind account.
- App Attest doesn't work in a notification extension or, as far as known, on the simulator. Tickets can only be tried on the iPhone.
- `packages/mobile/ios` is generated and not in git.
- Apple's published App Attest example can't pass `verifyAttestation`: its nonce covers the raw challenge instead of its hash, and it is a system app (category 1). The test checks it with `readAttestation`, which covers everything but the hashing step and the environment rules. Expo's module does hash the challenge with SHA-256 (seen in the source of 58.0.2). 6.3 is the first real proof of the whole check.
- The category extension is a 4-byte little-endian byte string.
- Log only `AttestationError.message`, never its `cause`.
- `@peculiar/x509` needs `reflect-metadata` imported before it, and its peers `asn1js` and `@peculiar/asn1-schema` as dependencies of our own, because `bunfig.toml` turns peer installs off. All tried in Bun only; the Workers runtime is proven in 2.4.
- `cd packages/relay && bun run smoke` runs the relay in the real Workers runtime on this Mac, with throwaway keys and a fake Apple. It proves the certificate, CBOR and signing libraries there.
- The relay answers 200 for every notification it could read, refused or not. A computer also has to expect 400, 413, 429, 500 and pages from something in between. `k`, `n` and `c` must be base64url exactly as an encoder writes it, `group` lower-case hex, `expiresAt` a whole number.
- The relay lower-cases the device token before it checks a proof. The phone attests the lower-case one.
- Workers record outgoing URLs in traces, and Apple's holds the device token. Keep `traces` off in `wrangler.jsonc`.
- The free Workers plan allows 10 ms of CPU per request, and a fresh copy's first signature may take longer. 6.2 checks it.
- happy-dom, loaded when tests run from the repo root, has an `atob` that refuses line breaks. Real ones accept them.
- In `test.each`, bun passes a `done` callback when a row is shorter than the function's parameters, and the test then hangs.
- `bun test` over the whole repo fails in hundreds of UI tests, because mocks leak between files. Run the packages you touch separately.
- `packages/shared/src/push-relay/fixtures/envelope.json` is `{ key: { id, secret }, nonce, contents, envelope }`. WebCrypto wrote it, not `sealPush`. The decrypted JSON has an extra `pad` field that the phone ignores.
- The computer accepts a relay address only as an exact origin, such as `https://host`: no slash at the end. A malformed `relay` makes the whole registration fail, so `app.config.ts` turns `TASKFLOW_RELAY_URL` into an origin and the phone refuses a ticket with unexpected characters.
- `lastError` keeps "The relay refused the ticket." until a notification gets through, also after the phone brought a new ticket. The phone therefore takes that text for `ready`.
- The Mobile Access page is 474 px wide inside the dialog. Vite needs `bunx --bun vite`: with Node 26 the Monaco plugin crashes.
- The computer repeats a relay message only if `isRelayMessage` (shared `relay-messages.ts`) knows it. Any other becomes "Taskflow's notification service has a problem.", so a new relay text has to be added there.
- A security scanner flags that the phone chooses the relay's address. The spec wants it so: only a paired phone can, and it can already run terminals on the computer.
- `simctl push` shows a notification without starting the extension (iOS 27.0 simulator), also after the app registered for remote notifications. That iOS starts it is unproven until 6.3. Everything else was seen in the simulator: the extension's code, run there with the extension's entitlements, opens the message with the key from the shared group and doesn't find the saved machines. Its result, pushed as a plain notification, shows Approve and Deny, and a tap opens the right session.
- To run code with a target's entitlements in the simulator: compile it with `-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker <the build's …-Simulated.xcent>`, then `xcrun simctl spawn <udid> <binary>`.
- In a development build, native modules can be called through Metro's debugger: `globalThis.expo.modules.ExpoSecureStore`. It doesn't wait for promises, so put the result in a global.
- The signing check ran on a simulator build signed by hand, not yet on one signed with the team's certificate. The first device build (6.3) also registers the App ID `<bundle ID>.notifications` with Apple.
- `extra.pushKeyGroup` is in the config. `native/relay.ts` passes it as `accessGroup`. In a development build the config comes from Metro, not from the app, so Metro has to run with the app's `APP_VARIANT`. `bun run dev` sets `development`; the same goes for `extra.relayUrl`.
- `testflight.ts` checks the archive, before Xcode signs it again for distribution. 6.4 is the first proof of the uploaded build.
- Seen in the simulator (iOS 27.0) with Section 5's code: the app starts, the store saves, confirms and forgets an entry in the shared Keychain group, the development address is in the config, `attest` gives `RelayUnsupportedError`, and there is no push token. Not seen on a screen: the two new status lines.
- `pod install` needs `LANG=en_US.UTF-8` in an agent's shell. `xcrun simctl launch <udid> <bundle ID> --initialUrl http://localhost:<port>` opens a development build on Metro without iOS's "Open in" question.
- `relay-failed` can also mean that the Keychain couldn't be read or written. The log says which.
- App Attest needs no entitlement in the config as far as known; without one a build signed for development uses Apple's sandbox. 6.3 proves it.
- The owner keeps the two key files in their Downloads folder and lets agents pipe them to `wrangler secret put` without looking inside. For any other secret, use Taskflow's `request_secret`. The dev sealing secret was made on the way in and saved nowhere, so in 6.3 it can only be replaced, not moved to `SEALING_SECRET_PREVIOUS`.
- The owner dropped two checks of 6.3: Show Previews set to Never, and a restart without unlocking. So the general text after a restart is covered by tests only. The sandbox and the dev app on the iPhone are removed.
- Locked phone (12:38 local): the alert arrives and reads "Notification" while the phone is locked. The owner tapped it, the chat opened, and they approved there within 11 seconds.
- The `bearingkind.com` zone is in the BearingKind account, on the free website plan. The Workers plan can't be read with the Wrangler login; the owner sees it in the dashboard.
- The production sealing secret was made on the way in and saved nowhere, like the dev one. Changing it cancels all tickets until each phone connects again.
- The production relay also answers over plain HTTP. The app and the computers only use HTTPS.
- CPU on the deployed dev Worker: a ticket 21 to 28 ms, a notification after a pause 16 to 19 ms, right after another 2 ms. All are over or near the free plan's 10 ms, but none of these requests was cut off. `wrangler tail --format json` shows it as `cpuTime`.
- For device checks, build with `APP_VARIANT=development bun scripts/install-device.ts --udid <id> --generic --configuration Release`: the app then starts without Metro. Its signing check passed on a build signed with the team's certificate.
- The phone reaches a sandboxed backend through Tailscale: `mobileAccess: { enabled: true, tailscalePort: 8443 }` in the sandbox's `settings.json`. Port 443 belongs to the owner's Taskflow. Stopping the backend with SIGINT removes the mapping.
- The owner's Claude settings accept edits, so a test chat only asks for a shell command, such as `openssl rand -out x.txt -hex 4`.
- `agent-device`'s shared daemon may run without the team ID. Give your own `AGENT_DEVICE_STATE_DIR` instead of restarting it. It can't lock the phone. `devicectl device capture screenrecording --duration` records banners.
- macOS `pkill -f "x" -n` also takes `-n` as a pattern and hits every process with "-n" in its command line. Stop a sandbox by its PID.

## Deviations

- `PushRegistration` is a type alias of `PushAddress`, because the linter refuses an interface that adds nothing. Section 3 turns it into `extends PushAddress` with `relay`. `parsePushRegistration` is gone; `parsePushRegister` calls `parsePushAddress` itself.
- The nonce extension is compared as one whole DER value instead of parsed. It has only one encoding.
- `attestation.ts` also exports `readAttestation` and `APPLE_ROOT`, both for tests only.
- `RelayDeps.fetch` is a plain function type instead of `typeof fetch`, so fakes need no cast.
- `createRelay` is in `relay.ts`. `index.ts` exports only the Worker, as Cloudflare takes other exports for entry points.
- The shared code also exports `APNS_BAD_KEY` and `APNS_UNREACHABLE`; both senders use them.
- The smoke run takes its secrets from a temporary `--env-file`, not `.dev.vars.dev`, so it can't overwrite anyone's.
- `main` is set per environment in `wrangler.jsonc`. At the top level, Wrangler would deploy a Worker without bindings when `--env` is missing.
- Not changed after the review: the deploy script takes any account ID that is set. The spec asks for no more, and ours can't be in the repo.
- `sealPush` pads to at least 512 bytes. The IDs alone take about 226, so with 256 the length would tell a short title from a long one. IDs that leave no room for a text give "The notification is too long." without a retry.
- `createRelayClient` takes `fetch` as a plain function type, like the relay.
- `mobile-auth.ts` has `hasRelayAccess(id)` for the `route` answer. `PushSendResult` is now the shared `RelaySendResponse`.
- Without a push key the desktop row is titled "Notifications" instead of "Push key", and it shows nothing until the state is known.
- The extension's target is called `TaskflowNotifications`; its sources are copied from `targets/notification-service` at each prebuild. A Swift file added later needs a prebuild with `--clean`.
- The extension guards its state with `NSLock`: Swift 6 refuses a `Mutex` around the system's content handler.
- The signing check is in `scripts/push-signing.ts`. It replaces `requirePushEntitlement` and also runs in `install-device.ts`.
- `PushConnection.relay` also has `device`, for the wait per pairing. The connection is built in `lib/push-connection.ts`, so the tests use the same guard as the app.
- The controller has a second new dependency, `keepPairings`, which calls `keepOnly`. `pairingId` takes a token instead of a machine.
- When the Keychain can't be read, the phone registers without a ticket, so a computer with its own key isn't affected.
- A failed `forget` is tried again every 30 seconds. `keepOnly` isn't: its list would be out of date.
- A cancelled re-pair whose new token was already in use ends that connection and goes back to the earlier pairing. Before, it stayed on the cancelled token.
- `requestTicket` takes `FetchLike` from mobile-core, like the other clients.
- Not changed after the final review: when the saved machines in the Keychain aren't valid JSON, the phone starts with an empty list and deletes the message keys. Only the app writes that entry, and without the list those pairings can't be used from the phone anyway.
