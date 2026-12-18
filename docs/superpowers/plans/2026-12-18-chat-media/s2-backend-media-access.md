# Section 2: backend signed media URLs and the media route

t3code sources: `apps/server/src/assets/AssetAccess.ts` (mint `:344-472, 644-673`, token `:982-1025`, fetch checks `:1134-1198`), `assets/MediaFile.ts:56-167` (inode-pinned open, streaming), `auth/PayloadSigner.ts`, `auth/serverInternalPaths.ts`, `http.ts:94-193, 273-461, 775-855` (headers, Range, ETag, route).

Taskflow hooks: `packages/backend/src/config.ts` (`readOrCreateSecret`), `api/router.ts` (principals, `register`), `ws/auth.ts` (`isMobilePublicRequest` and the local-candidate logic), `ws/mobile-policy.ts` (`MOBILE_SCOPED_SESSION_WS_TYPES`, `isMobileHttpRouteAllowed`), `handlers/session.ts` (WS handlers), `services/task-store.ts` (`.sdk.jsonl` naming), `services/session-lifecycle.ts` (`.sdk.jsonl` deletion), the session-log orphan sweep (see memory `project_session_log_findings`).

### Task 2.1: payload signer and media store paths

**Files:**
- Create: `packages/backend/src/services/media/payload-signer.ts`, `media-store.ts`, tests in `packages/backend/src/services/media/__tests__/`.
- Modify: `packages/backend/src/config.ts` (`readOrCreateMediaSigningKey(baseDir, instanceId): string`, 32 random bytes base64url, file `media-signing-key-<instanceId>`).

**Produces:**
- `createPayloadSigner(key: string): { sign<T>(claims: T): string; verify<T>(token: string): T | null }` — `base64url(JSON) + "." + base64url(HMAC-SHA256)`, constant-time compare; `verify` returns null on any malformation.
- `mediaStoreDir(sessionId: string): string` — `<dir of that session's .sdk.jsonl>/<sessionId>.media`. Find the directory the `.sdk.jsonl` files live in (`task-store.ts`) and reuse its helper; do not duplicate the path logic.
- `removeMediaStore(sessionId): Promise<void>` (rm -rf, no throw when missing) — call it wherever `.sdk.jsonl` is deleted (`session-lifecycle.ts`) and from the orphan sweep for stores whose `.sdk.jsonl` no longer exists.

Tests: round trip; flipped signature byte → null; edited claims with old signature → null; `"a.b.c"` → null; `removeMediaStore` on a missing dir resolves.

- [ ] failing tests → implement → `bun test packages/backend/src/services/media/__tests__` → commit `feat(backend): media payload signer and per-session media store`.

### Task 2.2: MediaAccess mint and resolve

**Files:**
- Create: `packages/backend/src/services/media/media-access.ts` (+ test).

**Consumes:** `SdkMediaResource`, `MediaUrlCreateResponse`, `MEDIA_LIMITS`, `mediaKindFromPath`, `mediaMimeType`, `readImageSize` (Section 1).

**Produces:**
```ts
interface MediaAccessDeps {
  signer: PayloadSigner; now(): number;
  sessionCwd(sessionId: string): Promise<string | null>;
  forbiddenRoots: string[];                // base dir, data dir, config dir (realpath'd), "/dev", "/proc"
  storeFile(sessionId: string, rel: string): string;   // path inside mediaStoreDir
  toolOutputImage(sessionId: string, itemId: string, index: number): Promise<{ file: string; mimeType: string } | null>;
  attachment(sessionId: string, attachmentId: string): Promise<{ file: string; mimeType: string; name: string } | null>;
}
createMediaAccess(deps): {
  mint(sessionId: string, resource: SdkMediaResource, opts?: { download?: boolean }): Promise<MediaUrlCreateResponse>;  // throws MediaError(code: "not-found" | "forbidden" | "not-media")
  resolve(token: string, fileName: string): Promise<ResolvedMedia | null>;   // null → 404
}
type ResolvedMedia = { file: string; mimeType: string; size: number; mtimeMs: number; download: boolean; fd: number };
```
Claims: `{ v: 1, kind: "file", path, dev, ino, exp, download? } | { v: 1, kind: "store", sessionId, rel, mimeType, exp, download? }`. URL `/api/media/<token>/<encodeURIComponent(basename)>`; `resolve` rejects a `fileName` that differs from the claim's basename.

`file` rules exactly as `00-design.md` → Security rules (copy t3 `MediaFile.ts` open sequence: `realpath` → equals claim → `open(O_RDONLY|O_NOFOLLOW|O_NONBLOCK)` → `fstat` regular file with the claimed dev/ino; close the fd on any failure). `revision` = `${dev}:${ino}:${size}:${mtimeMs}`; `width`/`height` from `readImageSize` on the first 64 KiB for images.

Tests (Review Focus 4): relative path resolves against `sessionCwd`; `~/x.png` → forbidden; `<forbiddenRoot>/api-token-x.png` → forbidden; `.txt` → not-media; a directory named `a.png` → not-found; a FIFO named `f.png` (`mkfifo` in a temp dir) → not-found; mint, then replace the file with a symlink to another image → `resolve` null; mint, then advance `now` past 1 h → null; wrong `fileName` → null; a valid mint resolves to the right size and mime; `tool-output`/`attachment` resolve only through the deps callbacks.

- [ ] failing tests → implement → run → commit `feat(backend): mint and resolve signed media URLs (from t3code)`.

### Task 2.3: HTTP route `/api/media/<token>/<name>`

**Files:**
- Create: `packages/backend/src/api/routes/media-routes.ts` (+ `packages/backend/tests/api/media-routes.test.ts`).
- Modify: `api/routes.ts` (register), `ws/auth.ts` (requests whose path starts with `/api/media/` and method GET/HEAD — and POST `/api/media/upload/` from Section 4 — pass authentication for every principal, like `isMobilePublicRequest`; the token in the path is the credential), `ws/mobile-policy.ts` (`isMobileHttpRouteAllowed` allows them too).

Behaviour: GET and HEAD; headers, ETag/304, single `Range` (206 with `Content-Range`, 416 on unsatisfiable), SVG CSP, audio/video `no-store`, download disposition — all per `00-design.md`. Stream from the fd (`Bun.file(fd)` with `slice` for ranges) and close the fd after the response. Never log the token.

Tests: 200 with `nosniff` and `private, max-age=3600`; HEAD has no body; `Range: bytes=0-9` → 206, 10 bytes; `bytes=999999-` on a small file → 416; `If-None-Match` with the ETag → 304; SVG → CSP header; `.mp4` → `no-store`; bad token → 404; a request with **no** auth header and no cookie succeeds (route is public); a mobile bearer request succeeds; `/api/media` with a different method → 405 or 404.

- [ ] failing tests → implement → `bun test packages/backend/tests/api/media-routes.test.ts packages/backend/tests/ws/auth.test.ts packages/backend/src/ws/auth.mobile.test.ts` → commit `feat(backend): serve signed media over /api/media`.

### Task 2.4: `MEDIA_URL_CREATE` WS handler and mobile policy

**Files:**
- Modify: `packages/backend/src/handlers/session.ts` (register `MSG.MEDIA_URL_CREATE`), `ws/mobile-policy.ts` (add to `MOBILE_SCOPED_SESSION_WS_TYPES`), the backend wiring that constructs handlers (`index.ts`) to build `createMediaAccess` once.
- Test: `packages/backend/src/handlers/__tests__/session-media.test.ts`, plus a case in `ws/auth.mobile.test.ts`.

Handler: validate payload shape (string `sessionId`, known `resource.kind`, `index` a non-negative integer); refuse `principal === "sdk-agent"`; the session must exist (live or with a transcript); `sessionCwd` = the session's recorded cwd (the SDK session manager knows it; fall back to the owning task/project workspace dir, the same rule `SdkSessionPane` uses on the desktop).

Tests: local mints for a file in `/tmp`; mobile mints for an eligible session; mobile is rejected for an ineligible session (guard); `sdk-agent` rejected; unknown session → error; malformed payload → error.

- [ ] failing tests → implement → run the handler test and `bun test packages/backend/src/ws/auth.mobile.test.ts` → commit `feat(backend): MEDIA_URL_CREATE for desktop and mobile clients`.
