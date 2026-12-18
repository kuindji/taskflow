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
- **Auth:** a new `ws/auth.ts` verdict `{ ok: true, kind: "media" }` for exactly `GET|HEAD /api/media/<token>/<name>`, `POST|OPTIONS /api/media/upload/<token>`, never an upgrade. It is decided after the existing host and origin checks on loopback (regardless of Mobile Access), on the active Tailnet host and on the provisional probe host. `ws/server.ts` dispatches it to the API router with a new principal `"media-token"`; `api/router.ts` lets that principal reach only the media routes.
- **CORS:** media routes answer with `Access-Control-Allow-Origin: *` (non-credentialed; the token is the credential) and `OPTIONS` for the upload route (`Allow-Methods: POST`, `Allow-Headers: Content-Type`). This lets the packaged Electron renderer (`loadFile`, `file://`) and Vite upload, and fetch bytes for Copy and Save without a tainted canvas.
- **Origin** is the backend's HTTP origin as the client knows it: desktop `originFor(backendId)` (re-read on reattach; a new SSH port invalidates the cache), mobile the active `MobileTarget.origin`, published by the connection after a successful handshake.
- **Media store:** owner-independent, keyed by session id: `<dataDir>/sdk-media/<sessionId>/` with `tool/`, `att/`, `pending/`. The root is created by the backend and its realpath is pinned at startup; every path component under it is server-generated (`[A-Za-z0-9-]`, plus a fixed extension). Deleted by TaskStore wherever sessions are deleted (single session, owner-wide, global cleanup) and swept when no SessionRef refers to it and it is older than 24 h. Per-session budget 1 GiB; over it, new tool images are skipped and uploads refused ("Media storage for this session is full").

## Capability, not protocol bump

`MOBILE_PROTOCOL_VERSION` stays 1: `checkMobileProtocol` (`packages/mobile-core/src/protocol.ts`) reports `backend-outdated` when `current < app`, so a bump would lock new phones out of old desktops. Instead `SystemInfo.media?: { version: 1 }` advertises the feature. Clients without it (old backends; desktops attached to an old remote backend) render the "Image unavailable" placeholder for minted media, still load direct `https` images, and hide attach. An old backend answers an unknown type with `No handler for message type: …` (`ws/router.ts:35-42`); the client cache treats that text as "unsupported" too.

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

Additions: `SdkUserMessageItem.attachments?`, `SdkToolCallItem.outputImages?`, `SdkSessionPromptPayload.attachments?: string[]`, the session snapshot meta `imageInput?: boolean`, `SystemInfo.media?`. New `MSG`: `MEDIA_URL_CREATE: "media:url-create"`, `ATTACHMENT_UPLOAD_CREATE: "media:attachment-upload-create"` (session-scoped for the mobile guard; `sessionId` at the top of the payload).

New item fields must survive every path an item takes: live upserts, `.sdk.jsonl` replay (`sdk-session-manager.ts:1163-1193`), later upserts that replace an item (`:1518-1528`; drivers must carry the fields forward), and history-page item budgeting (`:818-838`; the media arrays are small and never truncated).

## Security rules (Section 2 owns them)

- **One descriptor read path** (`openMediaFile`): canonicalise (`realpath`), check roots, `open(O_RDONLY | O_NOFOLLOW | O_NONBLOCK)`, `fstat` regular file, compare dev/ino to the claim (file claims) or to the `lstat` of the canonical store path (store claims), and re-check the canonical path still equals the expected one after opening. The caller owns the fd; every response path closes it: HEAD, 304, 416, range end, stream end, client cancel, error.
- **`file` mint:** relative paths resolve against the session's `SessionRef.cwd` (fallback: the owning task/project workspace dir); `~/` refused; forbidden roots = canonical base dir, data dir, config dir (`config.ts` separates the movable data root from config), the media store root, `/dev`, `/proc`; extension must be image, video or audio.
- **Store claims** name a server-generated relative path; resolution joins it to the pinned store root, never to a client string.
- Who may mint: `local` any session; `mobile` only through the scoped guard; `sdk-agent` never.
- **Headers:** `Content-Type` from the server's extension table (store files: the sniffed type), `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=<min(300, seconds left)>` for desktop-bound claims and `private, no-store` for mobile-bound claims and audio/video; weak ETag `W/"<size>-<mtimeMs>"` with 304; single `Range` (206/416, `Accept-Ranges: bytes`); SVG `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`; `download: true` → `Content-Disposition: attachment; filename*=UTF-8''…` and `application/octet-stream`. Display names are capped at 100 bytes and stripped of `/`, `\` and control characters.
- **Client-side untrusted media:** mobile SVG ≤ 1 MiB, sanitised before `react-native-svg` parses it (drop `script`, `foreignObject`, `image`, every `href`/`xlink:href` not starting with `#`, `on*` attributes, external `url(...)`), so a native SVG can never fetch. Images larger than 50 MiB are not downloaded for thumbnails or the viewer (placeholder with Share/Save only). The viewer decodes with ImageIO thumbnails at ≤ 4096 px (never a full decode first); animated images ≤ 200 frames.
- Logs never print tokens.

## Limits

| What | Value |
|---|---|
| Media URL lifetime | 1 h; clients re-mint after 30 min or at `expiresAt − 5 min` |
| Upload URL lifetime | 10 min |
| Tool-output images | ≤ 8 per item, ≤ 10 MiB each, ≤ 32 MiB per item, png/jpeg/gif/webp |
| Attachments | ≤ 10 per message, ≤ 10 MiB each, png/jpeg/gif/webp |
| Pending uploads per session | ≤ 20 files, ≤ 100 MiB; swept after 24 h |
| Store per session | 1 GiB; uploads also need 1 GiB free disk |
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
