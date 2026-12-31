# Section 6: live

Read the spec's "Checks" and "What the owner does". Each deployment, the secrets and the TestFlight upload need the owner's word first.

### Task 6.1: Final review before anything is live

- [x] Review the whole change against the spec, as `chain.md` says, with extra weight on the relay: it will be public code guarding the owner's push key.
- [x] `git log -p <first commit>^.. -- packages/relay packages/shared packages/backend packages/mobile` holds no secret, account ID or real token.

### Task 6.2: The development relay

- [x] **Gate:** ask the owner to approve deploying `taskflow-push-dev`, and to create a sandbox push key for it or name the one to reuse.
- [x] Deploy with `scripts/deploy.ts dev`. The owner enters the four secrets from `packages/relay/README.md`. Until then ticket and send requests answer 500, and that is fine.
- [x] From outside: a challenge works; a made-up ticket gives `bad-ticket`; a made-up proof gives 403; 15 fast challenge requests bring at least one 429 (the limit is approximate).
- [x] CPU time in the Worker's metrics, for a ticket and for the first notification after a pause. The free plan allows 10 ms per request, and the first signature of a fresh copy took over 40 ms on this Mac. If requests end with "exceeded CPU", ask the owner about the paid plan, or fill `@noble/curves`' tables when the module loads (`p256.Point.BASE.precompute`), which counts as start-up.

### Task 6.3: The owner's iPhone, dev app

Use the `agent-device` skill. The computer runs a sandbox backend without a push key.

- [x] "Show notifications" on: a ticket arrives, the status line says notifications arrive while the app is closed.
- [x] Each of these, with the app closed: full text; Approve on the notification reaches the agent; a tap opens the chat; two alerts of one chat replace each other; opening the chat clears it; "Send test".
- [x] The same alert with the phone locked: it arrives, and a tap opens the chat, where the owner approved it. The Approve button itself was only used on an unlocked phone; 6.4 has it on the locked one.
- [x] An alert before and after a renewed ticket still replace each other. Do it together with the sealing secret below.
- [x] Unpair on the phone while the computer can't be reached, so that it keeps the registration, then make it send: general text, silent.
- Dropped by the owner on 2026-12-31: Show Previews set to Never.
- [x] Two alerts on both sides of a 40-minute step (xx:00, xx:40, xx:20 UTC and so on) arrive, and `wrangler tail` shows no `TooManyProviderTokenUpdates`.
- [ ] Restart the phone and don't unlock it: general text with sound. Unlocking needs the owner.
- [x] Add a push key on the computer, then remove it: the route changes both ways without pairing again.
- [x] Change the dev sealing secret without the previous one: the next alert fails, and reconnecting repairs it.
- [ ] Optional: keep one real development attestation as a test fixture only if the owner agrees. It holds a device-bound public key and the app ID.

### Task 6.4: Production

- [ ] **Gate:** ask the owner to approve deploying `taskflow-push`, and to create its production key. First confirm that the `bearingkind.com` zone is in the BearingKind account, and which Workers plan it has: the free one stops at 100,000 requests a day, refused ones included.
- [ ] With the owner's word, add a rate limiting rule for `taskflow-push.bearingkind.com` in the Cloudflare dashboard: block an IP address over 100 requests in 10 seconds. It stops floods before they reach the Worker.
- [ ] Deploy, the owner enters the secrets, repeat the outside checks of 6.2 on the custom domain.
- [ ] **Gate:** the owner asks for the version bump, push, desktop release and TestFlight upload. The relay is live before the phone build ships.
- [ ] On TestFlight, with a computer without a key: one permission alert with the phone locked, and Approve.
- [ ] Reply to the open TaskTray comment on secrets, update the wiki if the project has one, the TaskTray log and handoff, and set the task to in review.
