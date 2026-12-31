# Section 3: the computer

Read the spec's "Encryption", "Which route a computer uses", "Errors", "What people see" and "Older versions".

## Files

- `packages/shared/src/types/mobile.ts`, `packages/backend/src/services/mobile-auth.ts`, `packages/backend/src/handlers/mobile.ts`
- `packages/backend/src/services/push/push-envelope.ts` (new), `relay-client.ts` (new), `apns-client.ts`, `push-notifier.ts`; wiring in `packages/backend/src/index.ts`
- `packages/shared/src/push-relay/fixtures/envelope.json` (new), read by the Swift check in Section 4
- `packages/ui/src/components/settings/sections/PushKeyRow.tsx`

### Task 3.1: Registration

**Produces:**

```ts
/** How a computer without a push key reaches this phone. */
export interface PushRelayAccess { url: string; ticket: string; key: { /** 8 bytes, base64url */ id: string; /** 32 bytes, base64url */ secret: string } }
export interface PushRegistration extends PushAddress { relay?: PushRelayAccess }
export interface MobilePushRegisterResponse { key: "set" | "missing"; lastError: string | null; /** Absent from computers older than the relay. */ route?: "own-key" | "relay" | "none" }
```

- `url` is an HTTPS origin only: no path, query or credentials, up to 200 characters. A malformed `relay` makes the whole payload invalid.
- `route` is `own-key` when `pushKeys.status()` is `set` or `error`; else `relay` when the stored registration has `relay`; else `none`.
- `PushSendResult` gains `{ ok: false; reason: "bad-ticket"; message }`. `notePushResult` then removes `relay` from the registration, keeps the rest, and stores the SHA-256 of the refused ticket. `setPush` with that same ticket stores the registration without `relay`, so `route` is `none`; another ticket clears the mark. As with tokens, a result for a ticket that has been replaced changes nothing: pass the ticket along in `notePushResult`'s second argument, now `{ token: string; ticket?: string }`.
- `setPush` changes memory before it saves, so today a failed save followed by the same request answers success without saving. Keep a flag that a save is owed and save again. The phone takes this answer as "the computer has the new key".
- `PushTarget` gains `groupKey: string`: HMAC-SHA-256 with the pairing's stored `tokenHash` as key over `push-group`, in hex. It stays the same when the ticket and message key are renewed.
- The ticket and message key stay in the sessions file, which `writePrivateJsonAtomic` already limits to the user.

- [ ] Tests in `src/services/__tests__/mobile-auth.test.ts` and `handlers/__tests__/mobile-push.test.ts`: round trip through a reload; each malformed field refused, including `http://`; a payload without `relay` as today; all three routes, and `error` counts as `own-key`; a refused ticket sent again gives `none`, also after a reload; a new one gives `relay`; a late refusal of a replaced ticket keeps the new one; a save that fails once and the same request again, then a reload, has the new ticket; `MOBILE_DEVICES_LIST` holds neither ticket nor secret.
- [ ] Implement, run, commit `feat(push): keep a phone's relay access`.

### Task 3.2: Encryption and the relay client

**Produces:**

```ts
// push-envelope.ts
export interface PushContents { text: string; answerable: boolean; thread: string; data: PushAlertData }
export function sealPush(key: PushRelayAccess["key"], contents: PushContents, nonce?: Uint8Array): PushEnvelope;
export function pushGroup(groupKey: string, id: string): string; // first 32 hex characters of HMAC-SHA-256(groupKey, id)
// relay-client.ts
export interface RelayMessage { access: PushRelayAccess; contents: PushContents; group: string; expiresAt: number }
export type RelayResult = RelaySendResponse | { ok: false; reason: "not-wanted" };
export interface RelayClient { send(message: RelayMessage, mayStart: () => boolean): Promise<RelayResult>; dispose(): void }
export function createRelayClient(deps?: { fetch?: typeof fetch; timeoutMs?: number }): RelayClient;
```

- AES-256-GCM, random 12-byte nonce, additional data `taskflow-push-v1`. The plaintext is the contents as JSON with an extra `pad` string of spaces that brings its UTF-8 length to a multiple of 256, at most 1792 bytes. If it doesn't fit, shorten `text` by whole graphemes (`Intl.Segmenter`) and end it with `…`.
- The client never throws, follows no redirects and gives up after 10 s. `mayStart` is asked right before the request. Any answer that isn't a well-formed `RelaySendResponse` (a proxy's HTML, a 5xx) is `failed` with `Couldn't reach Taskflow's notification service.` and `retryAfterMs: 2_000`; only a parsed `bad-ticket` counts as one.

- [ ] Write `fixtures/envelope.json`: the key ID, secret (bytes 0 to 31), nonce (bytes 0 to 11), contents with an emoji and `answerable: true`, and the envelope they give. A test checks `sealPush` against it.
- [ ] Test `push-envelope.test.ts`: decrypts with `node:crypto`; 10- and 60-character texts give the same length; a 5000-character title and one of 500 family emoji stay within limits, decrypt to whole characters and keep `data` intact; the full body the relay builds for Apple is under 4096 bytes at the maximum size; two calls use different nonces.
- [ ] Test `relay-client.test.ts` with a fake `fetch`: the exact request; each response kind; HTML with status 200; a redirect; a timeout; `mayStart` false sends nothing; no error message holds the ticket, text or secret.
- [ ] Implement, run, commit `feat(push): encrypt alerts for the relay`.

### Task 3.3: Route choice

In `push-notifier.ts` add the dependency `relay: Pick<RelayClient, "send">`. `Prepared.key` becomes `PushKey | Error | null`, and `prepare` no longer stops without a key.

- A key: today's code, untouched. An `Error`: noted, as today, with no relay attempt.
- No key and `registration.relay`: send there, with `thread` = the session ID, `group` = `pushGroup(target.groupKey, sessionId)` (or the test's collapse ID) and the same `answerable`, `data` and expiry. The `mayStart` check also compares the ticket.
- Neither: that phone is skipped without a note.
- Claims, the single retry and `release` work the same for both routes. `bad-ticket` isn't retried.
- `ApnsMessage` no longer accepts `relay`, so it can't reach Apple by accident.
- `sendTest`: without a key it uses the relay; a phone without a ticket gets `Open Taskflow on this device once, so it can receive notifications.`; no phones is an error, as today. The "Add a push key first" error goes away.

- [ ] Tests in `push-notifier.test.ts`: all existing ones pass unchanged apart from setup and the one that expects "Add a push key first", which has no phone and now expects "No phone is registered for notifications"; no key + ticket goes to the relay with exactly these contents; key + ticket goes to Apple only; a Keychain error reaches neither; a key added between two alerts switches the route, and removing it switches back; one chat's alerts before and after a renewed key have the same group; a retry after `failed`; `bad-ticket` is noted and not retried; two phones on two routes; `sendTest` in each case.
- [ ] Implement, wire in `index.ts` (dispose it too), run, commit `feat(push): use the relay without a push key`.

### Task 3.4: Desktop settings

`PushKeyRow.tsx`. Without a key:

- macOS intro: `Notifications go through Taskflow's relay, which can't read them. Add your own key only if you build the iPhone app yourself.` Where to create a key moves below the form, which opens with an `Add your own key` button.
- Elsewhere (`unsupported`): `Notifications go through Taskflow's relay, which can't read them.`
- "Send test" shows in all three states: key, no key, unsupported.

With a key it looks and works as today.

- [ ] Tests in `PushKeyRow.test.tsx` for each state's text and buttons. Run it alone: `bun test packages/ui/src/components/settings/sections/PushKeyRow.test.tsx`.
- [ ] Implement. Look at all three states in a browser at the dialog's real width.
- [ ] Section checks: the touched tests one file at a time, typecheck and lint of shared, backend and ui. Commit `feat(ui): make the push key optional`.
