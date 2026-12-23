# Section 2: The push key and Apple's push service

### Task 2.1: The key in the Keychain

**Files:**
- Create: `packages/backend/src/services/push/push-key-store.ts`, `packages/backend/tests/services/push-key-store.test.ts`
- Modify: `packages/shared/src/types/mobile.ts`

**Interfaces — Produces:**

```ts
// shared
export type PushKeyStatus =
    | { state: "unsupported" }                                   // not macOS
    | { state: "none" }
    | { state: "set"; keyId: string; teamId: string }
    | { state: "error"; message: string };                       // Keychain locked or refused
export interface PushKeySetPayload { p8: string; keyId: string; teamId: string }

// backend
export interface PushKey { p8: string; keyId: string; teamId: string }
export interface PushKeyStore {
    status(): Promise<PushKeyStatus>;
    read(): Promise<PushKey | null>;
    set(key: PushKey): Promise<void>;
    remove(): Promise<void>;
}
export function createPushKeyStore(deps: {
    account: string;                       // config.backendUid: every config folder has its own, also a sandbox called "main"
    platform?: NodeJS.Platform;
    runSecurity?: (args: string[], stdin?: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}): PushKeyStore;
```

- Keychain item: service `taskflow-apns-key`, the given account, value = base64 of the JSON `{p8, keyId, teamId}`.
- Store the key as `createPrivateKey(p8).export({ type: "pkcs8", format: "pem" })`, not the file's own text, so its size is fixed.
- Write with `security -i`: exactly one `add-generic-password -U …` line on stdin, then EOF. Its line buffer is 4,096 bytes; refuse a longer line. Read the item back after writing and compare, because `-i` can hide a failed command.
- Use the login keychain for writing, reading and removing: its path is what `security login-keychain` prints, unquoted, asked once.
- Read with `find-generic-password -w`; exit code 44 means there is none. 10 s timeout. Never pass on what `security` printed.
- The key is read once and kept in memory until `set` or `remove`. A failed read is not kept.

- [ ] Write the failing tests with a fake `runSecurity`: round trip; a key file with 8 KB of trailing blank lines is stored in its short form; a write that reports success but reads back nothing fails; two accounts don't see each other's key; replace; remove; 44 → `none`; another exit code → `error`; Linux → `unsupported` without running anything; no argument list ever contains the key or its base64; `error.message` and thrown messages never contain it either. Validation messages: `Key ID must be 10 letters or digits`, `Team ID must be 10 letters or digits` (`/^[A-Z0-9]{10}$/` after trimming and upper-casing), `That file isn't an Apple push key` (not a P-256 private key by `createPrivateKey`). Generate test keys with `generateKeyPairSync("ec", { namedCurve: "P-256" })`.
- [ ] Run `bun test packages/backend/tests/services/push-key-store.test.ts`. Expected: FAIL.
- [ ] Implement. Then check once against the real Keychain with a generated key and the account `tsk60-test`: set, read, remove, and no prompt appears. Remove the item.
- [ ] Run the test. Expected: PASS.
- [ ] Commit: `feat(backend): keep the push key in the Keychain`.

### Task 2.2: Sending to Apple

**Files:**
- Create: `packages/backend/src/services/push/apns-client.ts`, `packages/backend/tests/services/apns-client.test.ts`

**Interfaces — Consumes:** `PushKey`. **Produces:**

```ts
export interface ApnsMessage {
    token: string; bundleId: string; environment: "development" | "production";
    text: string; collapseId: string; data: PushAlertData; expiresAt: number; // ms
}
// shared/types/mobile.ts: what a notification carries for the tap. `device` is the pairing's public
// id, which the phone knows as the part of its token before the dot. No sessionId: a test.
export interface PushAlertData { device: string; sessionId?: string; requestId?: string; outcome?: string }
export type ApnsResult =
    | { ok: true }
    /** `retryAfterMs`: one more try is allowed after this long. The caller decides whether it still makes sense. */
    | { ok: false; reason: "bad-token" | "bad-key" | "failed"; message: string; retryAfterMs?: number }
    | { ok: false; reason: "not-wanted" };
/** `mayStart` is asked with the connection open, right before the request goes out; false sends nothing. */
export interface ApnsClient { send(key: PushKey, message: ApnsMessage, mayStart: () => boolean): Promise<ApnsResult>; keyChanged(): void; dispose(): void }
export function createApnsClient(deps?: { origins?: Record<"development" | "production", string>; now?: () => number; timeoutMs?: number }): ApnsClient;
```

- Hosts: `https://api.push.apple.com` and `https://api.sandbox.push.apple.com`. `POST /3/device/<token>`.
- Headers: `authorization: bearer <jwt>`, `apns-topic`, `apns-push-type: alert`, `apns-priority: 10`, `apns-expiration: <expiresAt in seconds>`, `apns-collapse-id` (at most 64 bytes).
- Body: `{ aps: { alert: { body: text }, sound: "default", "thread-id": collapseId }, taskflow: data }`.
- JWT: ES256, header `{alg, kid}`, claims `{iss: teamId, iat}`, signed with `dsaEncoding: "ieee-p1363"`. Reused for 50 minutes; dropped by `keyChanged()`.
- One HTTP/2 connection per environment, kept and shared, as Apple asks. Dropped on error, GOAWAY, `keyChanged()`, `dispose()`, or after an hour without use. It must not keep the process alive. 10 s limit per attempt.
- `send` makes one attempt and never repeats by itself. It waits until the connection is open before it asks `mayStart`.
- Results: 200 ok. 410, or 400 `BadDeviceToken` / `DeviceTokenNotForTopic` → `bad-token`. Other 403 → `bad-key`. The rest is `failed`, with `retryAfterMs`: 403 `ExpiredProviderToken` 0 s, after dropping the JWT; timeout and network errors 2 s; 429 `TooManyRequests` 30 s; 5xx 15 min (Apple's rule); none for 429 `TooManyProviderTokenUpdates` and everything else.
- Messages for people: `Apple refused the push key. Check the key ID and team ID.`, `Couldn't reach Apple's push service.`, `Apple refused the notification: <reason>`. Never the token or JWT.

- [ ] Write the failing tests against a local `http2.createServer()`: the exact path, headers and body; the JWT verifies with the public key; one JWT for two sends within 50 minutes, a new one after; every row of the results above with `retryAfterMs`; `mayStart` turning false while the connection opens → no request; two sends share one connection; a closed connection is replaced on the next send; a server that never answers resolves within the limit; a refused connection doesn't throw; `dispose` closes everything.
- [ ] Run `bun test packages/backend/tests/services/apns-client.test.ts`. Expected: FAIL.
- [ ] Implement. Run again. Expected: PASS.
- [ ] Check the packaged case: write a throwaway script outside the repo that imports this client, build it with `bun build <script> --compile --outfile <temp>`, run it, and see that it gets `403 MissingProviderToken` or `InvalidProviderToken` from the sandbox host with a generated key: `node:http2` must work in a compiled binary too. Delete both.
- [ ] Commit: `feat(backend): send notifications to Apple's push service`.
