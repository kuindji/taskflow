# Handoff: push relay

**Next step:** Section 2.

## Done

- 2026-12-31: spec and plan approved by the owner. Plan reviewed in three rounds (Codex, Neon, Codex), every confirmed finding worked in. The third round's only finding (`setReadyEpoch(0)` missing in `remove`) was fixed after it and not reviewed again.
- 2026-12-31: Section 1. Commits 7d932cc0 (contract), 58b78088 (challenge), c9b73b31 (tickets), 137b34d7 (App Attest), eb4f0705 (review follow-ups). Neon's review at level 2: clear, with follow-ups. The useful ones are in the last commit, which was not reviewed again. The next review is Codex's turn, usage permitting.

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
- `bun test` over the whole repo fails in hundreds of UI tests, because mocks leak between files. Run the packages you touch separately.

## Deviations

- `PushRegistration` is a type alias of `PushAddress`, because the linter refuses an interface that adds nothing. Section 3 turns it into `extends PushAddress` with `relay`. `parsePushRegistration` is gone; `parsePushRegister` calls `parsePushAddress` itself.
- The nonce extension is compared as one whole DER value instead of parsed. It has only one encoding.
- `attestation.ts` also exports `readAttestation` and `APPLE_ROOT`, both for tests only.
