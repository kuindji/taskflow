# Handoff: push relay

**Next step:** Section 1.

## Done

- 2026-12-31: spec and plan approved by the owner. Plan reviewed in three rounds (Codex, Neon, Codex), every confirmed finding worked in. The third round's only finding (`setReadyEpoch(0)` missing in `remove`) was fixed after it and not reviewed again.

## Facts

- A deployed Worker reaches both of Apple's push hosts (12 of 12 requests). Local `wrangler dev` can't. In a Worker, `fetch` with `redirect: "error"` throws before sending; use `"manual"`.
- The Wrangler login on this Mac reaches several accounts, some of other people. Always set `CLOUDFLARE_ACCOUNT_ID` to the one named BearingKind (`bunx wrangler whoami`).
- `taskflow-push.bearingkind.com` was free in DNS. Not checked: that the zone is in the BearingKind account.
- App Attest doesn't work in a notification extension or, as far as known, on the simulator. Tickets can only be tried on the iPhone.
- `packages/mobile/ios` is generated and not in git.

## Deviations

None.
