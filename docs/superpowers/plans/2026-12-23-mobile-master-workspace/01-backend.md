# Section 1: backend

- `packages/backend/src/ws/mobile-policy.ts`
  - `MASTER_SESSIONS_LIST` joins the allowed reads and the allowed global broadcasts.
  - `SESSION_CREATE` accepts exactly one of `taskId`, `projectId`, `master: true`. Any other `master` value than `true`, `false` or absent is refused.
  - `CLOSED_CHAT_LIST` still needs a task or project.
- `packages/backend/src/services/session-lifecycle.ts`
  - `isOwnerActiveForMobile`: true for master.
  - `isSessionMobileEligible`: drop the master early return. A PTY session is still refused.
  - `isOwnerVisibleToMobileBroadcast`: any owner that isn't being removed. `closeClientSession` uses it for `mobileVisible` instead of its own copy of the rule.
  - `isOwnerReadableForMedia` then no longer depends on the audience: drop the `audience` parameter here, in `getMediaSessionContext` and in `media/media-access.ts` (`MediaAudience`, `sessionContext`). Phones are still checked by `mobileEligible` and `mobilePairingActive`.
  - `moveSession`: remove both status re-sends. They were added (d1b9fb7b, ccf1f2c9) for transitions a phone missed while a session was in master. The sends at launch and on a visit stay.
- `packages/backend/src/services/sdk/sdk-session-manager.ts`
  - `isMobileOwnerEligibleSync`: any live or starting owner qualifies. Two places exclude master: the early return and the final `taskId || projectId`, which production always reaches. Subscribing, prompts, the queue, pending requests and attachments all go through it.
  - `onSessionOwnerChanged`: remove it and its call. It only unsubscribed phones on a move to master; deliveries still check the pairing.
- Correct comments that say master is never visible to mobile.

Tests:
- Turn around those that expect refusal: `ws/auth.mobile.test.ts` (allowlist, media URL, move to master, broadcast filter, CLI visibility, visit), `ws/mobile-policy.test.ts`, `media/__tests__/media-access.test.ts`, and any others the suite turns up.
- Keep every CLI refusal, now including a master CLI session.
- Add: a phone creates, lists, subscribes to, prompts, answers an approval in, queues a message in, attaches an image to, renames, resumes and closes a master SDK session, through the production wiring; `master` with a `taskId` is refused; `cwd` with `master` is refused; revoking the phone stops master events and requests.
