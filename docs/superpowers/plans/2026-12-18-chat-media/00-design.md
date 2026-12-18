# Chat media: design and decisions

## Problem (2026-12-18 investigation)

- **Desktop:** `SdkMarkdown` (`packages/session-ui/src/markdown/SdkMarkdown.tsx`) passes `![](…)` straight to `<img>`. `https:` images load. Absolute and relative local paths resolve against the UI origin and break. `sdkMarkdownUrlTransform` strips `file:`, `data:`, `blob:` and `//`. A link to an image opens the editor. There is no lightbox.
- **Mobile:** `AssistantText.tsx` blocks every markdown image (`resolveImageSource` returns `{ uri: "" }`). `mobile-policy.ts` denies the mobile principal every HTTP route except auth status and logout.
- **Both:** the backend drops image blocks in tool results (`extractToolResultText` in `claude-driver.ts`, the `"image"` case in `acp-protocol.ts`). Codex `imageView` becomes a plain `file_read` row. Prompts are text only (`SdkSessionPromptPayload { sessionId, text }`, `sendPrompt(text)` in every driver).

## Owner decisions (2026-12-18)

1. **File scope:** media files anywhere on the machine, like t3code: any absolute path with an image, video or audio extension, except Taskflow's own data and config dirs. Every URL is signed per file and expires after 1 h.
2. **Scope:** everything t3code shows: markdown images, links to images, images a tool viewed, tool-output screenshots, generated images, inline video and audio, and attaching images in the composer (desktop and phone).
3. **iOS viewer:** copy t3code's Swift viewer (`T3NativeImageViewer`), with Save to Photos and Share.

Decisions made in the plan (flag in review if wrong):
- Composer attachments are **images only** (png, jpeg, gif, webp). t3code also attaches arbitrary files; that is document handling, not media display.
- **Remote `http(s)` images now load on the phone.** The native-app plan (its Section 6) blocked them so a chat never contacts a third party; t3code loads them, and the owner asked for t3code's behaviour. Release builds keep ATS: only `https` loads; `http` shows the placeholder.
- Not ported: Android viewer, HEIC/TIFF decoding on the desktop, the image annotation overlay, guest share pages, the HTML-preview image bridge, `github-media` proxying, inline pinch zoom on thumbnails (`ZoomableImagePressable`), PDF preview (PDF links stay links).
- Media in the store lives as long as the session (deleted with it), within a per-session budget. No reclaim of media whose items aged out of a compacted transcript.
- **Threat model.** The adversary is a network client holding a token (a lost phone, a leaked URL), not a local process: agents already run as the owner's user with full read access, so a local process racing directory renames gains nothing it doesn't already have. Path checks are therefore canonical-path based (`realpath` + `O_NOFOLLOW` + fd identity), not race-free descriptor-relative resolution (macOS has no `openat2`). Tests cover a symlink placed before minting and a file swapped after minting, not ancestor races during `open`.
- Hard links: the forbidden-root check is by canonical path. A hard link to a protected file placed elsewhere is served (same residual risk as t3code; an agent able to make one can already read the file).

## Architecture

```
client (desktop session-ui / mobile)                       backend
  resource {kind:"file", path} ──WS MEDIA_URL_CREATE──▶   MediaAccess.mint(): checks, signs claims
  ◀── { url: "/api/media/<token>/<name>", expiresAt, … }
  <img src = origin + url>  ─────HTTP GET (token only)──▶  auth verdict "media" → MediaAccess.resolve → bytes
```

- **Token:** `base64url(JSON claims) + "." + base64url(HMAC-SHA256)`, key from `readOrCreateSecret(join(baseDir, "media-signing-key-<instanceId>"), …)` (`packages/backend/src/config.ts`). Bad, expired, tampered or revoked tokens give 404.
- **Claims are bound** to `sessionId` always and to `mobileSessionId` (the pairing) when minted by a mobile principal. Redemption rechecks: the session is still readable (the guarded live/transcript lookup `session-lifecycle.ts` uses for transcripts, `:2568-2604`); for mobile claims also pairing active, Mobile Access enabled, session mobile-eligible.
- **Auth:** one exact matcher `matchMediaRoute(method, pathname)` (shared by `ws/auth.ts` and the route) for `GET|HEAD /api/media/<token>/<name>` and `POST|OPTIONS /api/media/upload/<token>`, never an upgrade. Its verdict `{ ok: true, kind: "media" }` is decided **after host validation and before the origin allowlist**: on loopback (regardless of Mobile Access) and on the active Tailnet host, any `Origin` (including `null` from the packaged Electron renderer) is accepted for these exact routes, because they are non-credentialed and the token is the credential. The provisional probe authority stays probe-only. Uploads also stay behind the existing data-directory gate (`index.ts:225`). `ws/server.ts` dispatches it to the API router with a new principal `"media-token"`; `api/router.ts` lets that principal reach only the media routes.
- **CORS:** media routes answer with `Access-Control-Allow-Origin: *` (non-credentialed; the token is the credential) and `OPTIONS` for the upload route (`Allow-Methods: POST`, `Allow-Headers: Content-Type`). This lets the packaged Electron renderer (`loadFile`, `file://`) and Vite upload, and fetch bytes for Copy and Save without a tainted canvas.
- **Origin** is the backend's HTTP origin as the client knows it: desktop `originFor(backendId)` (re-read on reattach; a new SSH port invalidates the cache), mobile the active `MobileTarget.origin`, published by the connection after a successful handshake.
- **Media store:** owner-independent, keyed by session id and instance-scoped like transcripts: `<dataDir>/sdk-media/<instanceId>/<sessionId>/` with `tool/`, `att/`, `pending/`. `sdk-media` is added to `DATA_ITEMS` in `services/data-dir-migrator.ts` so moving the data folder carries it; sweeps and global cleanup touch only the current instance's subtree. The root is created by the backend and its realpath is pinned at startup; every path component under it is server-generated (`[A-Za-z0-9-]`, plus a fixed extension). Deleted by TaskStore wherever sessions are deleted (single session; owner-wide, with the owner's session ids captured **before** its record is removed, so a session that never wrote a transcript is still found; global cleanup) and swept when no SessionRef refers to it and it is older than 24 h. Budgets: 1 GiB per session and 5 GiB per instance, shared by tool images and uploads, enforced through one in-process reservation ledger, **rebuilt at startup** from a scan of the instance store (committed bytes, pending files; stray `.part` files deleted) before the backend accepts requests, (bytes and slots are reserved synchronously before any write and released on publish, abort, expiry or failure; the backend is a single process, so the ledger is atomic). Over budget, tool images are skipped and uploads refused ("Media storage is full").

## Capability, not protocol bump

`MOBILE_PROTOCOL_VERSION` stays 1: `checkMobileProtocol` (`packages/mobile-core/src/protocol.ts`) reports `backend-outdated` when `current < app`, so a bump would lock new phones out of old desktops. Instead `SystemInfo.media?: { version: 1; attachments: boolean }` advertises the feature; `attachments` turns true only in Section 4.2, when uploads and prompt dispatch both exist, so an intermediate backend never offers attach. Clients without it (old backends; desktops attached to an old remote backend) render the "Image unavailable" placeholder for minted media, still load direct `https` images, and hide attach. An old backend answers an unknown type with `No handler for message type: …` (`ws/router.ts:35-42`); the client cache treats that text as "unsupported" too.

## Wire types (`packages/shared/src/types/media.ts`, Section 1)

```ts
type SdkMediaResource =
    | { kind: "file"; path: string }                         // absolute, or relative to the session cwd (SessionRef.cwd)
    | { kind: "tool-output"; itemId: string; index: number }
    | { kind: "attachment"; attachmentId: string };

interface MediaUrlCreatePayload { sessionId: string; resource: SdkMediaResource; download?: boolean }
interface MediaUrlCreateResponse {
    url: string;            // relative: /api/media/<token>/<encoded display name>
    expiresAt: string;      // ISO
    revision?: string;      // file: `${dev}:${ino}:${size}:${mtimeMs}`; stable cache key
    width?: number; height?: number;
}
interface AttachmentUploadCreatePayload { sessionId: string; name: string; mimeType: string; sizeBytes: number }
interface AttachmentUploadCreateResponse { attachmentId: string; url: string; expiresAt: string }   // POST url

interface SdkImageAttachment { id: string; name: string; mimeType: string; sizeBytes: number; width?: number; height?: number }
interface SdkOutputImage { index: number; mimeType: string; sizeBytes: number }
```

Additions: `SdkUserMessageItem.attachments?`, `SdkToolCallItem.outputImages?`, `SdkAssistantMessageItem.generatedImages?: { path: string }[]` (Codex generated images as a separate bounded field, ≤ 8, never appended to the text, so text truncation can't hide them), `SdkSessionPromptPayload.attachments?: string[]`, the session snapshot meta `imageInput?: boolean`, `SystemInfo.media?`. New `MSG`: `MEDIA_URL_CREATE: "media:url-create"`, `ATTACHMENT_UPLOAD_CREATE: "media:attachment-upload-create"` (session-scoped for the mobile guard; `sessionId` at the top of the payload).

New item fields must survive every path an item takes: transcript compaction (`task-store.ts` `buildBoundedItemMetadataCheckpoint`, `:1098`, keeps the media arrays, validated and bounded), live upserts, `.sdk.jsonl` replay (`sdk-session-manager.ts:1163-1193`), later upserts that replace an item (`:1518-1528`; drivers must carry the fields forward), and history-page item budgeting (`:818-838`). Media arrays are never truncated; each is bounded (≤ 10/8/8 entries, display names ≤ 100 bytes), and a single item larger than the requested page budget is admitted alone, as `buildHistoryPage` already does for an oversized first item, so the cursor always advances.

## Security rules (Section 2 owns them)

- **One descriptor read path** (`openMediaFile`): canonicalise (`realpath`), check roots, `open(O_RDONLY | O_NOFOLLOW | O_NONBLOCK)`, `fstat` regular file, compare dev/ino to the claim (file claims) or to the `lstat` of the canonical store path (store claims), and re-check the canonical path still equals the expected one after opening. The caller owns the fd; every response path closes it: HEAD, 304, 416, range end, stream end, client cancel, error.
- **Local machine only, decided before any filesystem call:** on Windows, refuse UNC paths (`\\server\share`, `//server/share`), device and Win32 namespaces (`\\?\`, `\\.\`, `//?/`, `//./`) and alternate data streams (`:` after the drive), and the same forms in the session cwd a relative path would join; this happens by string inspection, so a refused path never triggers SMB. Mapped network drive letters are accepted (residual: they are the owner's own mounts). POSIX paths have no such namespace.
- **`file` mint:** relative paths resolve against the session's `SessionRef.cwd` (fallback: the owning task/project workspace dir); `~/` refused; forbidden roots = canonical base dir, data dir, config dir (`config.ts` separates the movable data root from config), the media store root, `/dev`, `/proc`; extension (of the literal resolved path, `fileMediaMimeType`) must be image, video or audio.
- **Store claims** name a server-generated relative path; resolution joins it to the pinned store root, never to a client string.
- Who may mint: `local` any session; `mobile` only through the scoped guard; `sdk-agent` never.
- **Headers:** `Content-Type` from the server's extension table (store files: the sniffed type), `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=<min(300, seconds left)>` for desktop-bound claims and `private, no-store` for mobile-bound claims and audio/video; weak ETag `W/"<size>-<mtimeMs>"` with 304; single `Range` (206/416, `Accept-Ranges: bytes`); SVG `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`; `download: true` → `Content-Disposition: attachment; filename*=UTF-8''…` and `application/octet-stream`. Display names are capped at 100 bytes and stripped of `/`, `\` and control characters.
- **Redemption order:** verify token → session/pairing checks → `openMediaFile` → **re-check**: first the async eligibility lookup, then, synchronously with no `await` after it, the pairing, Mobile Access, the session's **current** owner (not master) and its closing/removing state (the pattern of the SDK read path, `sdk-session-manager.ts:2036`) → stream. A session moved to master during the lookup is refused. Live sessions use that live-owner check; **saved transcripts** (no live owner entry) resolve and validate their persisted owner under `sessionQueue`, the way the transcript loader does (`session-lifecycle.ts:2562`). Uploads close their part file and release their writer lease, **then** queue publication inside the session's mutation fence, where they use a **live-only** check that runs inside the queue they already hold (the reservation is bound to the session's live generation; a stopped or changed generation, or a non-live session, discards the part; the saved-transcript path is never used for uploads) and commit or discard (so a close that holds the fence never waits on a writer that waits on the fence). A failed re-check closes the fd or deletes the part. At most 32 concurrent media streams per backend; further requests get 503.
- **Client-side untrusted media:** mobile SVG ≤ 1 MiB, sanitised before `react-native-svg` parses it (drop `script`, `foreignObject`, `image`, every `href`/`xlink:href` not starting with `#`, `on*` attributes, external `url(...)`), so a native SVG can never fetch. Images larger than 50 MiB are not downloaded for thumbnails or the viewer (placeholder with Share/Save only); the limit is enforced while receiving, not from `Content-Length`. On the phone **every** markdown image (block or native list/table/inline) is first fetched by JS into the app cache with that limit (the *original*), then a **bounded thumbnail** (≤ 2048 px long side) is made natively with ImageIO `CGImageSourceCreateThumbnailAtIndex` (no full decode) after ImageIO's properties pass the budget (≤ 100 MP, ≤ 200 frames; any format ImageIO reads); only the thumbnail's `file://` URI reaches the fork or expo-image. Originals feed the viewer, Share and Save to Photos. Native-path SVG shows the placeholder. The viewer decodes with ImageIO thumbnails at ≤ 4096 px (never a full decode first); animated images ≤ 200 frames.
- Logs never print tokens.

## Limits

| What | Value |
|---|---|
| Media URL lifetime | 1 h; clients re-mint at `issued + max(60 s, min(ttl / 2, ttl − 5 min))` |
| Upload URL lifetime | 10 min |
| Tool-output images | ≤ 8 per item, ≤ 10 MiB each, ≤ 32 MiB per item, png/jpeg/gif/webp |
| Attachments | ≤ 10 per message, ≤ 3.75 MiB each (5 MB base64, Claude's per-image limit), ≤ 20 MiB per message, png/jpeg/gif/webp; clients downscale larger picks (long side ≤ 2048 px, JPEG 0.9 unless PNG with alpha) before upload, as t3 does |
| Pending uploads per session | ≤ 20 files, ≤ 100 MiB; swept after 24 h |
| Store | 1 GiB per session, 5 GiB per instance; uploads also need 1 GiB free disk; pending sweep on a 15-min timer |
| Concurrent media streams (server) | 32 |
| Concurrent mints per backend (client) | 6 |
| Mobile: SVG / download / decode | 1 MiB / 50 MiB / 4096 px, 200 frames |

## Global Constraints

- `bun` only; no `as any`; don't export what nothing imports; no lint disables; scope `bun fmt` to your files.
- Copied t3code code keeps its logic; rename `T3`/`t3` identifiers to Taskflow names. t3code is MIT and already listed in `THIRD_PARTY_LICENSES.md`; add the copied files to that section's file list.
- Shared worktree: stage files by explicit path; `git status` before each commit. `packages/shared/src/constants.ts` may carry another session's uncommitted edits: re-read it right before editing, and if the diff holds someone else's hunks when you commit, stage only yours (`git diff` → keep your hunks → `git apply --cached`).
- UI tests run from the repo root, one file at a time.

## Review Focus

1. A path with spaces, `%`, `#`, `?` or unicode (`![](</tmp/a b/shot%231.png>)`, `![](file:///tmp/%C3%A9.png)`): the right file is served and a real `#fragment` stays a fragment.
2. A chat left open and idle for more than an hour: subscribed images re-mint on their own; none stays broken; the viewer always opens with a fresh URL.
3. A backend without `SystemInfo.media` (old remote desktop) or an unreachable one: placeholders, no crash, no retry loop.
4. A secret with an image name (`<dataDir>/x.png`), a symlink swapped after minting (file or store ancestor), a FIFO named `.png`, a revoked phone replaying a minted URL: 404, never bytes.
5. A streaming message: an image in a growing message is minted once per resource, not once per chunk.
