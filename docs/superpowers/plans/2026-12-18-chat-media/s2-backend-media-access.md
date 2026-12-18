# Section 2: backend signed media URLs and the media route

t3code sources: `apps/server/src/assets/AssetAccess.ts` (mint `:344-472, 644-673`, token `:982-1025`, fetch checks `:1134-1198`), `assets/MediaFile.ts:56-167` (inode-pinned open, streaming), `auth/PayloadSigner.ts`, `auth/serverInternalPaths.ts`, `http.ts:94-193, 273-461, 775-855` (headers, Range, ETag, route).

Taskflow hooks: `config.ts` (`readOrCreateSecret`, data vs config roots `:26-40, :192-208`), `ws/auth.ts` (verdicts; loopback public branch `:329`, Tailnet branch `:235`), `ws/server.ts:250-266` (verdict dispatch), `api/router.ts` (`ApiPrincipal`, principal checks `:189`), `index.ts:225` (API guard), `ws/mobile-policy.ts`, `handlers/session.ts`, `services/task-store.ts` (session file naming `:803`, orphan sweep `:297-325`, reparent `:2197-2224`, owner-wide delete `:2307-2330`), `services/session-lifecycle.ts:2568-2604` (guarded transcript lookup).

Read `00-design.md` → Architecture, Security rules and Limits first: this section implements them exactly.

### Task 2.1: signer, store root and the descriptor read path

**Files:**
- Create: `packages/backend/src/services/media/payload-signer.ts`, `media-store.ts`, `open-media-file.ts`; tests in `packages/backend/src/services/media/__tests__/`.
- Modify: `task-store.ts` `buildBoundedItemMetadataCheckpoint` (`:1098`) keeps `attachments`, `outputImages` and `generatedImages` (validated, ≤ 10/8/8 entries), with a test that forces a tool upsert into a checkpoint, compacts, restarts and reads a history page.
- Modify: `config.ts` (`readOrCreateMediaSigningKey(baseDir, instanceId)`), `services/data-dir-migrator.ts` (`"sdk-media"` in `DATA_ITEMS`), `task-store.ts` (remove the store from single-session deletion; owner-wide deletion captures the owner's session ids from its SessionRefs **before** removing the record; global cleanup and the reference-based sweep remove this instance's stores with no SessionRef older than 24 h).

**Produces:**
- `createPayloadSigner(key: string): PayloadSigner` with `sign<T>(claims: T): string` and `verify<T>(token: string): T | null` (constant-time compare; null on any malformation).
- `createMediaStore(dataDir: string, instanceId: string): MediaStore` — `root` = `<dataDir>/sdk-media/<instanceId>` (created `0700`, realpath pinned), `sessionDir(sessionId)` (validates the id `[A-Za-z0-9-]{1,128}`), `path(sessionId, area: "tool" | "att" | "pending", name: string)` (name validated `[A-Za-z0-9-]+\.(png|jpg|gif|webp|json|part)`), `init(): Promise<void>` (startup scan that rebuilds the ledger and deletes stray parts; `index.ts` awaits it before serving, next to the other startup reconciliation at `:195`), `reserve(sessionId, bytes): Reservation | null` (throws on anything but a positive safe integer) (synchronous ledger: 1 GiB per session, 5 GiB per instance; `Reservation.commit()` / `release()`), `fence(sessionId)` (new reservations refused; unused reservations cancelled at once; active writers aborted), `remove(sessionId)` (fences, then waits only for writers that hold open files), `sweepOrphans(knownSessionIds: Set<string>, olderThanMs: number)`.
- `openMediaFile(path: string, expect: { dev: number; ino: number } | { canonical: string }, forbiddenRoots: string[]): Promise<OpenedMedia | null>` → `{ fd, size, mtimeMs, dev, ino, close(): Promise<void> }`, the sequence in `00-design.md` → Security rules.

Tests: signer round trip, flipped signature byte, edited claims, `"a.b.c"` → null; two `reserve` calls that together exceed the session budget → the second is null; a released reservation frees its bytes; removing a session right after an upload reservation with no POST completes at once; after a restart with a store near its budget, `init` restores the usage and a further reservation is refused; the migrator moves `sdk-media`; deleting a task whose session never wrote a transcript removes its store; main and dev instances side by side never touch each other's stores; store rejects `../x`, `a/b`, an id with `.`; `remove` on a missing dir resolves; `openMediaFile` returns null for: a path under a forbidden root, a directory, a FIFO named `f.png` (`mkfifo`), a final symlink, a symlinked ancestor present before the open, a dev/ino mismatch (threat model in `00-design.md`: no ancestor-race test); the fd is closed on every null path (count open fds via `/dev/fd` before and after); the sweep removes an unreferenced old store and keeps a referenced one; task deletion and owner-wide deletion remove the session's store.

- [ ] failing tests → implement → `bun test packages/backend/src/services/media/__tests__` + the task-store test file → commit `feat(backend): media signer, session media store and safe file opener`.

### Task 2.2: MediaAccess mint and resolve

**Files:** Create `services/media/media-access.ts` (+ test).

**Consumes:** Section 1 types and helpers; Task 2.1.

**Produces:**
```ts
interface MediaAccessDeps {
  signer: PayloadSigner; store: MediaStore; now(): number; forbiddenRoots: string[];
  /** Live sessions (published or not) and saved transcripts alike; null when the session no longer exists or is not readable. Not `loadSdkTranscript`, which rejects live sessions (`sdk-session-manager.ts:2207`). */
  sessionContext(sessionId: string): Promise<{ cwd: string | null } | null>;
  /** Mobile pairing still valid, Mobile Access on, session eligible. */
  mobileAllowed(mobileSessionId: string, sessionId: string): Promise<boolean>;
  toolOutputImage(sessionId: string, itemId: string, index: number): Promise<{ name: string; mimeType: string } | null>;  // store file name in tool/
  attachment(sessionId: string, attachmentId: string): Promise<{ name: string; displayName: string; mimeType: string } | null>;  // from att/<id>.json
}
createMediaAccess(deps): {
  mint(principal: { kind: "local" } | { kind: "mobile"; mobileSessionId: string }, sessionId: string, resource: SdkMediaResource, opts?: { download?: boolean }): Promise<MediaUrlCreateResponse>;  // throws MediaError("not-found" | "forbidden" | "not-media")
  resolve(token: string, fileName: string): Promise<ResolvedMedia | null>;   // null → 404; caller owns the fd
}
type ResolvedMedia = { media: OpenedMedia; mimeType: string; download: boolean; cache: "desktop" | "mobile"; expiresAt: number };
```
Claims: `{ v: 1, sid, msid?, exp, dl?, name, src: { kind: "file", path, dev, ino } | { kind: "store", area, file, mime } }`. Redemption: verify → `exp` → `name === fileName` → `sessionContext(sid)` non-null → for `msid`, `mobileAllowed` → `openMediaFile` → the same session/pairing checks **again** (close the fd and return null if either fails).

Tests (Review Focus 4): with a Windows path flavour (inject the platform), `\\host\share\a.png`, `//host/share/a.png`, `\\?\C:\a.png`, `\\.\pipe\x.png` and `C:\a.png:stream` are refused **without** `realpath`/`open` being called (spy), and a relative path under a UNC session cwd is refused; relative path resolves against the session cwd; `~/x.png` → forbidden; `<dataDir>/x.png` → forbidden; `.txt` → not-media; mint then swap the file for a symlink → `resolve` null; `now` past 1 h → null; wrong `fileName` → null; session deleted after minting → null; mobile claim after the pairing is revoked → null; mobile claim after Mobile Access is turned off → null; a pairing revoked while the **last** eligibility lookup is paused (deferred fake) → null and the fd is closed; a session moved to master during that lookup with the pairing still active → null; after a backend restart, a saved (not live) session's URL resolves, and after that saved session is moved to master it doesn't; a closing session → null; a live, never-persisted session mints and resolves; `tool-output`/`attachment` resolve only through the deps callbacks and their store files; `width`/`height` and `revision` present for a PNG.

- [ ] failing tests → implement → run → commit `feat(backend): mint and resolve signed media URLs (from t3code)`.

### Task 2.3: the `media` auth verdict and the HTTP route

**Files:**
- Create: `api/routes/media-routes.ts`, `packages/backend/tests/api/media-routes.test.ts`, real-server cases in `ws/server.test.ts`.
- Create: `api/media-route-match.ts` (`matchMediaRoute(method, pathname): { kind: "read" | "upload" | "preflight"; token: string; name?: string } | null`, + test), used by both auth and the route.
- Modify: `ws/auth.ts` (verdict `kind: "media"` after host validation and before the origin allowlist, per `00-design.md` → Architecture; not on the provisional authority), `ws/server.ts` (dispatch it to `apiRouter.handle(req, { principal: "media-token" })`), `api/router.ts` (`ApiPrincipal` gains `"media-token"`; it reaches only the media routes; other principals keep their rules), `index.ts` (the API guard accepts the new principal for media routes only), `api/routes.ts` (register).

Route behaviour: headers, ETag/304, Range, SVG CSP, cache policy, CORS and `OPTIONS` exactly as `00-design.md`. Stream with a `ReadableStream` that reads from the fd in 64 KiB chunks and closes it on end and in `cancel`; HEAD/304/416 close before responding.

Tests (real server, `ws/server.test.ts` style): token-only GET works on loopback with Mobile Access **off** and on the active Tailnet host; the provisional probe host refuses it; an upgrade to `/api/media/…` is refused; `Origin: null`, an allowed Vite origin and an arbitrary origin all get media on loopback, while an arbitrary origin on `/api/settings` is still refused; `/api/media/x` with a non-matching shape (extra segment, POST to a read path) is refused by auth; a 33rd concurrent stream gets 503; route tests: 200 headers, HEAD no body, `bytes=0-9` → 206, `bytes=999999-` → 416, `If-None-Match` → 304, SVG CSP, `.mp4` `no-store`, bad token 404, `OPTIONS` on the upload path → 204 with the CORS headers; fd count unchanged after each.

- [ ] failing tests → implement → `bun test packages/backend/tests/api/media-routes.test.ts`, then `packages/backend/src/ws/server.test.ts`, `packages/backend/tests/ws/auth.test.ts`, `packages/backend/src/ws/auth.mobile.test.ts` one at a time → commit `feat(backend): token-authenticated /api/media route`.

### Task 2.4: `MEDIA_URL_CREATE`, capability, mobile policy

**Files:**
- Modify: `handlers/session.ts` (register `MSG.MEDIA_URL_CREATE`; validate payload; principal → mint principal; `sdk-agent` refused), `ws/mobile-policy.ts` (add to `MOBILE_SCOPED_SESSION_WS_TYPES`), `SYSTEM_INFO` handler (`handlers/system.ts`: `media: { version: 1, attachments: false }`; Section 4.2 flips `attachments`), `index.ts` (build `createMediaStore` + `createMediaAccess` once; `sessionContext` from the guarded lookup; `mobileAllowed` from `MobileAuthService.isSessionActive` + the mobile-enabled flag + `isSessionMobileEligible`).
- Test: `handlers/__tests__/session-media.test.ts`, a case in `ws/auth.mobile.test.ts`.

Tests: local mints for a file in `/tmp`; mobile mints for an eligible session and is refused for an ineligible one; `sdk-agent` refused; unknown session → error; malformed payload (missing `sessionId`, negative `index`, unknown `kind`) → error; `SYSTEM_INFO` includes `media: { version: 1, attachments: false }`. Until Section 4 lands, the `attachment` dep returns null.

- [ ] failing tests → implement → run each file → commit `feat(backend): MEDIA_URL_CREATE and the media capability`.
