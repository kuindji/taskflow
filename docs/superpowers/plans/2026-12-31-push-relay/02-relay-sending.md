# Section 2: the relay sends

Read the spec's "The relay", "Errors", "Signing for Apple", "Rate limits", "Secrets" and "Development".

## Files

- `packages/shared/src/push-relay/apns-answer.ts` (new): Apple's answers, moved out of `packages/backend/src/services/push/apns-client.ts`.
- `packages/relay/src/`: `signing.ts`, `apns.ts`, `send.ts`, `tickets.ts`, `index.ts` (routes), `env.ts`.
- `packages/relay/wrangler.jsonc`, `packages/relay/scripts/deploy.ts`, `packages/relay/README.md`.

### Task 2.1: Share the reading of Apple's answers

**Produces:** `readApnsAnswer(answer: { status: number; body: string }): { ok: true } | PushSendFailure` and `apnsReason(answer): string` from `@taskflow/shared/push-relay`. Behaviour and texts stay exactly as in `apns-client.ts`; its existing tests are the proof.

- [ ] Move `answerReason`, `readAnswer`, `BAD_KEY` and the retry constants they use. Run `bun test packages/backend/tests/services/apns-client.test.ts`: PASS without editing it.
- [ ] Commit `refactor(push): share the reading of Apple's answers`.

### Task 2.2: One signing token for all copies

**Produces** (`signing.ts`): `apnsToken(key: { p8: string; keyId: string; teamId: string }, now: number): Promise<string>`.

- `iat = floor(seconds / 2400) * 2400`. Sign with `p256.sign(bytes, secret, { lowS: false })` from `@noble/curves/nist.js`; v2 hashes the message itself and is deterministic. Get the private scalar by importing the PKCS#8 with WebCrypto as extractable and exporting a JWK (`d`).

- [ ] Test `tests/signing.test.ts`: `node:crypto` verifies the signature (`dsaEncoding: "ieee-p1363"`); two calls at the first and last millisecond of a step give the identical string; the next step differs; header `{alg:"ES256",kid}` and claims `{iss,iat}` exactly; a broken PEM rejects without the PEM in the message.
- [ ] Implement, run, commit `feat(relay): sign for Apple`.

### Task 2.3: Send

**Produces:**

```ts
// env.ts
export interface RateLimit { limit(options: { key: string }): Promise<{ success: boolean }> }
export interface Env {
    BUNDLE_ID: string; ENVIRONMENT: string; /** Hashes of blocked device tokens, comma-separated. */ BLOCKED: string;
    APNS_KEY: string; APNS_KEY_ID: string; APNS_TEAM_ID: string; SEALING_SECRET: string; SEALING_SECRET_PREVIOUS?: string;
    TICKET_LIMIT: RateLimit; DEVICE_LIMIT: RateLimit; REGISTER_LIMIT: RateLimit;
}
export interface RelayDeps { fetch: typeof fetch; now: () => number; attestationRoot?: string }
// send.ts
export function sendNotification(request: RelaySendRequest, env: Env, deps: RelayDeps): Promise<RelaySendResponse>;
// tickets.ts; null when refused
export function issueTicket(request: RelayTicketRequest, env: Env, deps: RelayDeps): Promise<RelayTicketResponse | null>;
```

Order in `sendNotification`: open the ticket (`bad-ticket`), bundle and environment match this deployment (`bad-ticket`), blocked (`bad-ticket`), `TICKET_LIMIT` by ticket ID, `DEVICE_LIMIT` by the token's hash, then Apple. The hash is the first 32 hex characters of SHA-256 of the token: a token is random and long, so it needs no key, and `BLOCKED` stays right when the sealing secret changes. Over a limit: `failed`, `retryAfterMs: 60_000`, and one log line with the hash only.

To Apple: `POST /3/device/<token>`, the same headers as `apns-client.ts` (`apns-topic`, `apns-push-type: alert`, `apns-priority: 10`, `apns-expiration`, `apns-collapse-id` = group), `redirect: "manual"`, 10 s timeout. The body, and nothing from the sender beyond these fields:

```json
{ "aps": { "alert": { "body": "An agent needs you. Open Taskflow." }, "sound": "default", "mutable-content": 1, "thread-id": "<group>" }, "sealed": { "v": 1, "k": "…", "n": "…", "c": "…" } }
```

A network failure gives `failed` with `retryAfterMs: 2_000`. Apple's `bad-key` is logged with its reason and becomes `failed` with `Taskflow's notification service has a problem.` Apple's `429 TooManyProviderTokenUpdates`, which the shared reading treats as final, gets `retryAfterMs: 30_000` here. Cap `expiresAt` at one hour from now.

- [ ] Test `tests/send.test.ts` with a fake `fetch`: the exact URL, headers and body above; extra fields in the request or the envelope (`text`, `aps`) never reach Apple; each refusal in the order above sends nothing to Apple; two tickets of one token share `DEVICE_LIMIT`; a blocked phone stays blocked after the sealing secret changes, with a ticket under the previous one; `TooManyProviderTokenUpdates` gives 30 s; `410` gives `bad-token`; `403 InvalidProviderToken` gives the text above; `429` and `503` keep their waits; a thrown fetch gives 2 s; captured `console` output never holds the token, ticket, `c` or JWT.
- [ ] Test `tests/tickets.test.ts` with `fake-attestation.ts`: a good proof gives a ticket that `openTicket` reads, with `renewAt` 30 days on; the same proof twice gives the same ticket ID; an old challenge, another bundle, another environment, a changed token and a blocked token give null.
- [ ] Implement, run, commit `feat(relay): send notifications through Apple`.

### Task 2.4: Routes and configuration

`index.ts` default-exports `{ fetch(request, env) }` built by `createRelay(deps)`, so tests call it directly.

| Request | Answer |
|---|---|
| `GET /v1/challenge` | 200, or 429 over `REGISTER_LIMIT` (key: `CF-Connecting-IP`) |
| `POST /v1/tickets` | 200; 403 `{"error":"refused"}` for any refused proof, with the reason only in the log; 429 |
| `POST /v1/notifications` | 200 with `RelaySendResponse`, also for a refusal |
| malformed JSON or fields | 400 |
| body over 16 KB, by the bytes read | 413 |
| anything else | 404 |
| an unexpected error | 500 `{"error":"internal"}`, the message in the log only |

Field rules: `k` 11, `n` 16 and `c` 24 to 2600 base64url characters; `group` 32 hex; `ticket` up to 1024; `attestation` up to 12 KB. All answers carry `Cache-Control: no-store`. No CORS headers.

`wrangler.jsonc`: two environments with explicit names, `production` (`taskflow-push`, `com.bearingkind.taskflow`, custom domain `taskflow-push.bearingkind.com`, `workers_dev: false`) and `dev` (`taskflow-push-dev`, `com.bearingkind.taskflow.dev`, `workers_dev: true`). Each has its own rate limit `namespace_id`s, preview URLs off, and `observability` on with `invocation_logs: false`, so requests' headers and IP addresses aren't kept. No top-level deployable default. No account ID.

`scripts/deploy.ts <dev|production>` exits 2 with a clear message without exactly that argument or without `CLOUDFLARE_ACCOUNT_ID`, then runs `wrangler deploy --env <name>`.

`README.md`: what the relay is, the five secrets and how to enter them (`bunx wrangler secret put APNS_KEY --env production < AuthKey_….p8`; `openssl rand -base64 32 | bunx wrangler secret put SEALING_SECRET --env production`), changing the sealing secret with and without a gap, blocking a phone, the rate limiting rule on the domain, running your own.

- [ ] Test `tests/routes.test.ts`: every row above, a full challenge → ticket → send run, and a body over 16 KB without a `Content-Length`.
- [ ] Implement. `bunx wrangler deploy --dry-run --env dev` and `--env production` both bundle. Read their printed bindings: no secret values.
- [ ] Start `bunx wrangler dev --env dev --port <free port>` with throwaway values in `.dev.vars.dev`. A challenge works. Then run a second entry, `tests/smoke-worker.ts`, which is `createRelay` with the test root: a ticket request with a `fake-attestation.ts` proof gives **200** and a ticket, and one with a changed byte gives 403. That proves the certificate and CBOR libraries work in the Workers runtime. The deployed entry has no way to set another root. Stop it and delete `.dev.vars.dev`.
- [ ] Section checks as in Section 1. Commit `feat(relay): add the Worker and its deploy script`. Don't deploy.
