# Section 2 review triage

Sol (`gpt-6.2-sol`, prompted review of e18491c1, 008c7f14, e9ea7bdf, 22a695e9). The first run was cut off by OpenAI's content filter (security framing + a web search); the rerun was framed as an app code review with no web search. Fixes in 5a8e1556 (Opus subagent, checked by me).

| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | Blocker: the post-open re-check read the owner before awaiting mobile eligibility; a session moved to master during that await was still served | Confirmed (resolve re-check order + index.ts wiring) | Fixed: deps are now `mobileEligible` (async) → `sessionContext(sid, audience)` (sync owner tail) → sync `mobilePairingActive` + expiry; one `sessionChecks` path for mint, pre-open and post-open; paused-lookup tests |
| 2 | Major: a saved session being closed (teardown releases `sessionQueue`) still redeemed | Confirmed | Fixed: `isClosing` checked inside the queue and in the final sync step; test with the real `closeClientSession`, teardown paused |
| 3 | Major: expiry checked only at the start of redemption | Confirmed | Fixed: expiry in the final sync step; tests |
| 4 | Major: on Windows, the workspace fallback (`getProject` → `listProjects`) stats a UNC project path before the cwd string guard | Real, declined | `listProjects` already stats every project path on every listing the UI makes; a UNC project is the owner's own configuration, so this adds no new exposure |
| 5 | Minor: stream slot released before the fd close settled (33 fds possible) | Confirmed | Fixed: decrement in `finally` after close; test |
| 6 | Minor: global cleanup skips stores with an active ledger | Real, declined | `cleanupAllSessionLogs` has no production caller |
| 7 | Minor: audio/video had no ETag/304 | Confirmed (design wants it) | Fixed: validator for every type, `no-store` kept |
| D1 | Major: desktop master-agent chats got no media (`isOwnerVisibleToMobileBroadcast` used for local too) | Confirmed | Fixed: audience-aware `isOwnerReadableForMedia`; master allowed for local, refused for mobile; no workspace fallback for master |
| D2 | Minor: MIME taken from the canonical path (symlinked `shot.png` → extensionless file refused) | Confirmed deviation | Fixed: MIME (and display name) from the literal path, signed into the file claim; canonical/root/inode checks unchanged |
| D3–D5 | Signer API, confinement in ApiRouter, upload POST 404 | Accepted by Sol | – |

Also added `payload-signer.ts` and `open-media-file.ts` to THIRD_PARTY_LICENSES.md.
