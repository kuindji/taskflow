# Section 1: contract and tickets

Read the spec's "The relay", "App check without a database" and "Tickets".

## Files

- `packages/shared/src/push-relay/index.ts` (new; export `"./push-relay"` in `packages/shared/package.json`). A subpath, so the Worker doesn't bundle all of `@taskflow/shared`.
- `packages/relay/`: `package.json` (`@taskflow/relay`, private), `tsconfig.json` (extends the base, `types: ["bun"]`), `.gitignore`, `src/bytes.ts`, `src/secrets.ts`, `src/challenge.ts`, `src/ticket.ts`, `src/attestation.ts`, `tests/`.

### Task 1.1: The contract

**Produces** (`@taskflow/shared/push-relay`):

```ts
export interface PushAddress { token: string; bundleId: string; environment: "development" | "production" }
export interface RelayChallengeResponse { challenge: string }
export interface RelayTicketRequest extends PushAddress { challenge: string; keyId: string; attestation: string } // both base64, as Apple gives them
export interface RelayTicketResponse { ticket: string; /** ms */ renewAt: number }
/** base64url without padding. `k`: key ID, 8 bytes. `n`: nonce, 12 bytes. `c`: ciphertext then the 16-byte tag. */
export interface PushEnvelope { v: 1; k: string; n: string; c: string }
export interface RelaySendRequest { ticket: string; envelope: PushEnvelope; /** 32 hex characters */ group: string; /** ms */ expiresAt: number }
export type PushSendFailure = { ok: false; reason: "bad-token" | "bad-key" | "failed"; message: string; retryAfterMs?: number };
export type RelaySendResponse = { ok: true } | PushSendFailure | { ok: false; reason: "bad-ticket"; message: string };
export const RELAY_PATHS = { challenge: "/v1/challenge", ticket: "/v1/tickets", send: "/v1/notifications" } as const;
export function attestedText(challenge: string, address: PushAddress): string; // challenge, token, bundleId, environment joined with "\n"
export function parsePushAddress(value: unknown): PushAddress | null;
```

`PushRegistration` in `types/mobile.ts` becomes `extends PushAddress` with nothing added yet, and `parsePushRegistration` in `mobile-auth.ts` uses `parsePushAddress` (its rules move as they are: hex token of 64 to 200 characters, lower-cased).

- [x] Test `packages/shared/tests/push-relay.test.ts`: `attestedText("c", {token:"aa",bundleId:"b",environment:"production"}) === "c\naa\nb\nproduction"`; `parsePushAddress` refuses a token with a newline, a wrong environment and a missing field, and lower-cases the token.
- [x] Implement. Run it and `bun test packages/backend/src/services/__tests__/mobile-auth.test.ts`: PASS.
- [x] Commit `feat(shared): add the push relay's contract`.

### Task 1.2: Package, secrets, challenge

The commit that creates `packages/relay` contains its `.gitignore` from the start: `.dev.vars*`, `.env*`, `.wrangler/`, `*.p8`, `dist/`.

**Produces:**

```ts
// secrets.ts
export interface RelayKeys { challenge: CryptoKey; ticketId: CryptoKey; seal: CryptoKey; previousSeal: CryptoKey | null }
export function deriveKeys(sealingSecret: string, previous?: string): Promise<RelayKeys>;
// challenge.ts
export function createChallenge(keys: RelayKeys, now: number): Promise<string>;
export function checkChallenge(keys: RelayKeys, challenge: string, now: number): Promise<boolean>;
```

- The secret is base64 of at least 32 bytes; anything shorter throws. Each key comes from HKDF-SHA-256 with its own `info` string: HMAC-SHA-256 for the first two, AES-256-GCM for the seals.
- A challenge is `<time in base36>.<16 random bytes>.<HMAC of the first two parts>`. Compare with `crypto.subtle.verify`, never `===`. Refuse one from the future.

- [x] Test `tests/challenge.test.ts`: accepted at once and at 5 min; refused at 5 min + 1 ms, from 1 ms in the future, with one character of each part changed, with another secret, and for `""`, `"a.b"` and a 10 KB string.
- [x] Implement, run, commit `feat(relay): sign challenges`.

### Task 1.3: Sealed tickets

**Produces** (`ticket.ts`):

```ts
export interface Ticket extends PushAddress { id: string; issuedAt: number }
export function ticketIdFor(keys: RelayKeys, challenge: string): Promise<string>;
export function sealTicket(keys: RelayKeys, ticket: Ticket): Promise<string>;
export function openTicket(keys: RelayKeys, sealed: string, now: number): Promise<Ticket | null>;
```

- Format: `t1.` + base64url(12-byte nonce + ciphertext), the nonce fresh from `crypto.getRandomValues` for every seal, with `taskflow-ticket-v1` as additional data. `openTicket` tries the current key, then the previous one. Null for expired (365 days), malformed or foreign tickets; it never throws on input.

- [x] Test `tests/ticket.test.ts`: a round trip; sealed with the previous secret opens, and not once that is unset; one changed byte, `t2.`, an empty string and a challenge passed as a ticket give null; valid at 365 days, null 1 ms later; the same challenge gives the same ID; sealing the same ticket twice gives different text; the sealed text doesn't contain the token.
- [x] Implement, run, commit `feat(relay): seal tickets`.

### Task 1.4: App Attest

**Produces** (`attestation.ts`):

```ts
export interface AttestationInput { attestation: string; keyId: string; clientData: string; appId: string; environment: PushAddress["environment"]; now: number; /** PEM. Apple's, unless a test gives its own. */ root?: string }
/** Resolves when Apple vouches for this key, app and text; otherwise throws `AttestationError` with a short reason. */
export function verifyAttestation(input: AttestationInput): Promise<void>;
```

Checks, all required:

1. CBOR: `fmt` is `apple-appattest`, `attStmt.x5c` has exactly two certificates, `authData` is bytes.
2. The leaf is signed by the intermediate and that by the root; the root is the pinned one, not anything sent. All are within their dates, and the intermediate is a CA. Apple's root and intermediate use P-384 with SHA-384.
3. `SHA-256(authData + SHA-256(clientData))` equals the octet string in the leaf's extension `1.2.840.113635.100.8.2`. Parse the ASN.1; don't search for bytes.
4. `SHA-256` of the leaf's public key as an uncompressed point (65 bytes) equals the decoded `keyId`.
5. In `authData`: the first 32 bytes equal `SHA-256(appId)`; the counter is 0; the AAGUID is `appattest` and seven zero bytes for production, or for development `appattestdevelop` or `appattestsandbox` (Apple's validation page and its sandbox page each name one); the credential ID equals the decoded `keyId`.
6. After the credential ID (offset 55 + its length) comes the public key as one CBOR map (COSE), then, on newer iOS versions, a second CBOR map with the extensions. Read the first with `decodePartialCBOR`, continue where it ended, and read the rest as the extensions, whatever the flags byte says. Bytes left over after that are refused. In the extensions, when present: `apple_validation_category_01` must be 2 (TestFlight) or 4 (App Store) for production, 3 (development-signed) for development. Absent is fine, as older iOS versions don't send it. `apple_bundle_version_01` isn't checked: every version of the app may use the relay.

Apple's root: `https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem`, SHA-256 fingerprint `1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32`. It goes in the source as a constant (it is public), and a test checks the fingerprint.

- [x] Write `tests/fake-attestation.ts`: makes a P-384 root and intermediate, a P-256 leaf with the nonce extension, and the CBOR, with an option to break each part. Its `authData` has the COSE key, and the extensions map after it when asked for.
- [x] Test `tests/attestation.test.ts`: a good one passes in both environments. One failing test per numbered part: wrong `fmt`; one and three certificates; a leaf from another CA; the test root not given (so Apple's is used); an expired leaf; an intermediate that is no CA; other client data; another key ID; another app ID; counter 1; the development marker on production and the reverse; a changed credential ID; category 3 on production and 4 on development; a good one without extensions and one with the right category pass; extra bytes after the last map; `authData` cut short; not CBOR; not base64.
- [x] Test Apple's own example too, since the generated ones share our reading of the format: the attestation object, app ID, key ID and challenge from Apple's "Attestation Object Validation Guide" (`https://developer.apple.com/tutorials/data/documentation/devicecheck/attestation-object-validation-guide.json`), with `now` inside its certificate's dates and Apple's real root. It passes, and fails with one byte of the challenge changed. If the guide's example lacks a needed value, say so in the handoff; then 6.3 is the first real proof and nothing goes to production before it.
- [x] Implement, run, commit `feat(relay): check App Attest proofs`.

### Section checks

- [x] `bun test packages/relay packages/shared/tests/push-relay.test.ts`, `bun run --filter '@taskflow/{relay,shared,backend}' typecheck`, `bunx oxlint packages/relay packages/shared packages/backend`: clean.
- [x] `git check-ignore packages/relay/.dev.vars packages/relay/.env.production packages/relay/x.p8 packages/relay/.wrangler/x` prints all four.
