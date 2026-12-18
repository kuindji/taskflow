# Section 1: shared media types and helpers

Pure TypeScript in `packages/shared`. Everything later sections import comes from here.

t3code sources (HEAD `9fee7d719e`): `packages/shared/src/mediaPreview.ts`, `video.ts`, `image.ts`, `markdownLinks.ts:342-474``, `packages/client-runtime/src/mediaReference.ts`.

### Task 1.1: media types and protocol constants

**Files:**
- Create: `packages/shared/src/types/media.ts` (types exactly as in `00-design.md` → Wire types)
- Modify: `packages/shared/src/types/sdk.ts` (`SdkUserMessageItem.attachments?`, `SdkToolCallItem.outputImages?`, `SdkSessionPromptPayload.attachments?`)
- Modify: `packages/shared/src/constants.ts` (`MSG.MEDIA_URL_CREATE`, `MSG.ATTACHMENT_UPLOAD_CREATE`, `MSG.ATTACHMENT_DISCARD: "media:attachment-discard"`, `MEDIA_LIMITS`; `MOBILE_PROTOCOL_VERSION` stays 1, see `00-design.md` → Capability), `packages/shared/src/types/system.ts` (`SystemInfo.media?: { version: 1; attachments: boolean }`), `SdkAssistantMessageItem.generatedImages?: { path: string }[]`, the SDK snapshot meta type (`imageInput?: boolean`)
- Modify: `packages/shared/src/index.ts` (exports)

**Interfaces — Produces:**
- `SdkMediaResource`, `MediaUrlCreatePayload`, `MediaUrlCreateResponse`, `AttachmentUploadCreatePayload`, `AttachmentUploadCreateResponse`, `SdkImageAttachment`, `SdkOutputImage`.
- `MEDIA_LIMITS = { urlTtlMs: 3_600_000, urlRefreshMs: 1_800_000, uploadTtlMs: 600_000, maxOutputImages: 8, maxImageBytes: 10 * 1024 * 1024, maxAttachments: 10, maxAttachmentBytes: 3.75 * 1024 * 1024, maxAttachmentBytesPerMessage: 20 * 1024 * 1024, pendingSweepMs: 86_400_000, maxToolImageBytesPerItem: 32 * 1024 * 1024, maxPendingPerSession: 20, maxPendingBytesPerSession: 100 * 1024 * 1024, storeBudgetBytes: 1024 * 1024 * 1024 } as const`.
- `SENDABLE_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const`.
- `mediaResourceKey(sessionId: string, resource: SdkMediaResource): string` — stable cache key (`JSON.stringify([sessionId, kind, …fields])`).

- [ ] **Step 1:** test `media.test.ts` → `mediaResourceKey` gives equal keys for equal resources and different keys for a different `index` or `sessionId`.
- [ ] **Step 2:** implement, run `bun test packages/shared/src/types/media.test.ts`, `bun run --cwd packages/shared typecheck`.
- [ ] **Step 3:** commit `feat(shared): chat media wire types and limits`.

### Task 1.2: media kind and MIME tables

**Files:**
- Create: `packages/shared/src/utils/media-kind.ts`, test beside it.

Port t3 `mediaPreview.ts:22-111` and `video.ts:3-13`: image `.apng .avif .bmp .gif .ico .heic .heif .jfif .jpeg .jpg .png .svg .tif .tiff .webp`; video `avi m2t m2ts m4v mkv mov mp4 ogv webm`; audio `mp3 wav ogg oga flac aac m4a opus aiff weba`.

**Produces:**
- `mediaMimeType(url: string): string | null` (for **authored URLs/destinations** only: reads `data:` headers; for URLs uses the pathname; decodes; basename extension)
- `fileMediaMimeType(path: string): string | null` (for **literal filesystem paths**: the extension of the name exactly as given, no decoding, no `?`/`#` handling — used by the backend checks, viewed paths, generated paths and their gallery items)
- `mediaKindFromPath(path: string)` (literal) and `mediaKindFromUrl(url: string)` (authored): `"image" | "video" | "audio" | null`
- `isSendableImageMime(mime: string): boolean`
- `sniffImageMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null` (magic bytes; port t3 `image.ts`)
- `readImageSize(bytes: Uint8Array): { width: number; height: number } | null` for png/jpeg/gif/webp headers (port from t3 server `imageMime.ts` / `MessageMediaSizes.ts`; header bytes only)

Tests: `.PNG` upper case → image; `https://x.test/a.mp4?x=1` → video; `data:image/webp;base64,…` → `image/webp`; `/a/b.txt` → null; `fileMediaMimeType("/tmp/shot#1.png")` → `image/png`; `fileMediaMimeType("/tmp/report%2Epng")` → null; `sniffImageMime` on the 8 PNG signature bytes; `readImageSize` on a 1×1 PNG and a 2×3 JPEG fixture built in the test.

- [ ] Steps: failing tests → implement → `bun test packages/shared/src/utils/media-kind.test.ts` → commit `feat(shared): media kind tables and image header readers`.

### Task 1.3: markdown image source classification

**Files:**
- Create: `packages/shared/src/utils/markdown-media.ts`, test beside it.

Port t3 `markdownLinks.ts:342-474` (`normalizeMarkdownLinkDestination`, `splitMarkdownLinkSearchAndHash`, `markdownDestinationHostPath`, `classifyMarkdownImageSource`, `shouldRenderMarkdownImageAsFileLink`).

**Produces:**
- `type MarkdownMediaSource = { kind: "direct"; uri: string } | { kind: "file"; path: string; fragment: string } | { kind: "blocked" }`
- `classifyMarkdownMediaSource(src: string): MarkdownMediaSource` — takes the **raw, undecoded** destination and classifies it once: split query and fragment first, then percent-decode only the path (so `%23` and `%3F` stay literal characters of the name); `http(s):`, `data:`, `blob:`, `//` → direct (`//` stays; clients prefix `https:`); `file:` URL and absolute POSIX/Windows paths → file (percent-decoded, query/hash stripped, fragment kept); other schemes, `~/`, `#…`, `?…`, empty → blocked; **relative paths → file with the relative path** (the backend resolves them against the session cwd, so clients need no workspace root).
- `isMediaLinkTarget(href: string): boolean` — true when `classifyMarkdownMediaSource(href)` is not blocked and `mediaKindFromPath` is image, video or audio (used for "link to an image opens the viewer").
- (`markdownImageSources` lives in Section 4b, at the rendering boundary, because it needs a real Markdown parser.)

Tests (Review Focus 1): `</tmp/a b/shot%231.png>` → `{ kind: "file", path: "/tmp/a b/shot#1.png", fragment: "" }` (a literal `#` in a name must be percent-encoded, as t3 does); `</tmp/a.png#x>` → path `/tmp/a.png`, fragment `#x`; `file:///tmp/%C3%A9.png` → `/tmp/é.png`; `C:\x\y.png` → file; `~/a.png` → blocked; `javascript:x` → blocked; `img/a.png` → file `img/a.png`; 

- [ ] Steps: failing tests → port → `bun test packages/shared/src/utils/markdown-media.test.ts` → `bun run --cwd packages/shared typecheck` → commit `feat(shared): classify markdown media sources (from t3code)`.
