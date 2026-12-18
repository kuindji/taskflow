# Chat media: design and decisions

## Problem (2026-12-18 investigation)

- **Desktop:** `SdkMarkdown` (`packages/session-ui/src/markdown/SdkMarkdown.tsx`) passes `![](…)` straight to `<img>`. `https:` images load. Absolute and relative local paths resolve against the UI origin and break. `sdkMarkdownUrlTransform` strips `file:`. A link to an image opens the editor. There is no lightbox.
- **Mobile:** `AssistantText.tsx` blocks every markdown image (`resolveImageSource` returns `{ uri: "" }`). `mobile-policy.ts` denies the mobile principal every HTTP route except auth status and logout, so `/api/file/raw` is out of reach as well.
- **Both:** the backend drops image blocks in tool results (`extractToolResultText` in `claude-driver.ts`, the `"image"` case in `acp-protocol.ts`). Codex `imageView` becomes a plain `file_read` row. Prompts are text only (`SdkSessionPromptPayload { sessionId, text }`, `sendPrompt(text)` in every driver).

## Owner decisions (2026-12-18)

1. **File scope:** media files anywhere on the machine, like t3code: any absolute path with an image, video or audio extension, except Taskflow's own data and config dirs. Every URL is signed per file and expires after 1 h.
2. **Scope:** everything t3code shows: markdown images, links to images, images a tool viewed, tool-output screenshots, generated images, inline video and audio, and attaching images in the composer (desktop and phone).
3. **iOS viewer:** copy t3code's Swift viewer (`T3NativeImageViewer`), with Save to Photos and Share.

Decisions made in the plan (flag in review if wrong):
- Composer attachments are **images only** (png, jpeg, gif, webp). t3code also attaches arbitrary files; that is document handling, not media display.
- Not ported: Android viewer, HEIC/TIFF decoding on the desktop, the image annotation overlay, guest share pages, the HTML-preview image bridge, `github-media` proxying, t3's in-place pinch zoom on inline thumbnails (`ZoomableImagePressable`).
- `SdkComposer` exists only in `session-ui` (desktop) and `packages/mobile/src/session/Composer.tsx`. CLI terminal sessions are out of scope.

## Architecture

```
client (desktop session-ui / mobile)                      backend
  resource {kind:"file", path} ──WS MEDIA_URL_CREATE──▶  MediaAccess.mint(): checks, signs claims
  ◀── { url: "/api/media/<token>/<name>", expiresAt, … }
  <img src = origin + url>  ─────HTTP GET (no auth)────▶ MediaAccess.resolve(token) → bytes
```

- The signed token is the whole credential for the GET: `base64url(JSON claims) + "." + base64url(HMAC-SHA256)`, key from `readOrCreateSecret(join(baseDir, "media-signing-key-<instanceId>"), …)` (`packages/backend/src/config.ts`). Bad, expired or tampered tokens give 404.
- `origin` is the backend's HTTP origin as the client already knows it: desktop `originFor(backendId)` (`packages/ui/src/lib/connection-registry`), mobile `MobileTarget.origin`.
- Bytes that are not user files live in the **media store**: `<sessionDataDir>/<sessionId>.media/` next to the session's `.sdk.jsonl` (Section 2 locates the dir). Subfolders: `tool/`, `att/`, `pending/`. The store is deleted wherever the `.sdk.jsonl` is deleted, and in the orphan sweep.

## Wire types (`packages/shared/src/types/media.ts`, Section 1)

```ts
type SdkMediaResource =
    | { kind: "file"; path: string }                         // absolute, file:, or relative to the session cwd
    | { kind: "tool-output"; itemId: string; index: number }
    | { kind: "attachment"; attachmentId: string };

interface MediaUrlCreatePayload { sessionId: string; resource: SdkMediaResource; download?: boolean }
interface MediaUrlCreateResponse {
    url: string;            // relative: /api/media/<token>/<encoded name>
    expiresAt: string;      // ISO
    revision?: string;      // file: `${dev}:${ino}:${size}:${mtimeMs}`; stable cache key
    width?: number; height?: number;   // images whose header was readable
}

interface AttachmentUploadCreatePayload { sessionId: string; name: string; mimeType: string; sizeBytes: number }
interface AttachmentUploadCreateResponse { attachmentId: string; url: string; expiresAt: string } // POST url

interface SdkImageAttachment { id: string; name: string; mimeType: string; sizeBytes: number; width?: number; height?: number }
interface SdkOutputImage { index: number; mimeType: string; sizeBytes: number }
```

Additions to existing types (`packages/shared/src/types/sdk.ts`):
- `SdkUserMessageItem.attachments?: SdkImageAttachment[]`
- `SdkToolCallItem.outputImages?: SdkOutputImage[]`
- `SdkSessionPromptPayload.attachments?: string[]` (pending attachment ids from upload)

New `MSG` constants: `MEDIA_URL_CREATE: "media:url-create"`, `ATTACHMENT_UPLOAD_CREATE: "media:attachment-upload-create"`. Both are session-scoped for the mobile guard (`sessionId` at the top of the payload).

`MOBILE_PROTOCOL_VERSION` 1 → 2; `MOBILE_PROTOCOL_MIN_SUPPORTED` stays 1. A client on an older backend (protocol 1, or `MEDIA_URL_CREATE` rejected as unknown) shows the "Image unavailable" placeholder and the composer hides attach.

## Security rules (Section 2 owns them)

- `file` mint: resolve relative paths against the session's cwd; expand nothing (`~/` is refused); `realpath`; refuse a path inside the Taskflow base/data/config dir, `/dev`, `/proc`, or a non-regular file; the extension must be in the media table (image, video, audio). Claims pin `{path, dev, ino}`. At fetch: `realpath` must still equal the claim, open with `O_NOFOLLOW | O_NONBLOCK`, `fstat` dev/ino must match.
- `tool-output`/`attachment` mint: the item or attachment must belong to that session; the bytes come only from the media store.
- Who may mint: `local` for any session; `mobile` only for sessions the mobile guard allows (scoped type); `sdk-agent` never.
- Response headers: `Content-Type` from the server's extension table only, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=3600` (audio/video: `private, no-store`), weak ETag `W/"<size>-<mtimeMs>"` with 304, single-range `Range` support (206/416, `Accept-Ranges: bytes`). SVG: `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`. `download: true` claims: `Content-Disposition: attachment` and `application/octet-stream`.
- Logs never print tokens.

## Limits

| What | Value |
|---|---|
| Media URL lifetime | 1 h; clients re-mint after 30 min |
| Upload URL lifetime | 10 min |
| Tool-output images | ≤ 8 per item, ≤ 10 MiB each, png/jpeg/gif/webp |
| Attachments | ≤ 10 per message, ≤ 10 MiB each, png/jpeg/gif/webp |
| Pending uploads swept after | 24 h |
| Concurrent mints per backend (client) | 6 |
| Mobile viewer decode size | ≤ 4096 px (t3 value) |

## Global Constraints

- `bun` only; no `as any`; don't export what nothing imports; no lint disables; scope `bun fmt` to your files.
- Copied t3code code keeps its logic; rename `T3`/`t3` identifiers to Taskflow names. t3code is MIT and already listed in `THIRD_PARTY_LICENSES.md`; add the copied files to that section's file list.
- Shared worktree: stage files by explicit path; don't touch other sessions' uncommitted files (`git status` before each commit). `packages/shared/src/constants.ts` may carry another session's uncommitted edits: re-read it right before editing, and if the diff holds someone else's hunks when you commit, stage only yours (`git diff packages/shared/src/constants.ts` → keep your hunks → `git apply --cached`).
- UI tests run from the repo root, one file at a time.

## Review Focus

1. A path with spaces, `%`, `#` or unicode (`![](</tmp/a b/shot#1.png>)`, `![](file:///tmp/%C3%A9.png)`): the right file is served and a `#fragment` stays a fragment.
2. A chat left open for more than an hour: images re-mint before or when the URL expires; none stays broken.
3. A backend without `MEDIA_URL_CREATE` (old remote desktop, old phone protocol) or an unreachable one: a placeholder, no crash, no retry loop.
4. A secret with an image name (`<baseDir>/api-token-x.png`), a symlink swapped after minting, a FIFO named `.png`: 404, never bytes.
5. A streaming message: an image in a growing message is minted once per resource, not once per chunk.
