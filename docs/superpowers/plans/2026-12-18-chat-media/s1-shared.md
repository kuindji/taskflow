# Section 1: shared media types and helpers

Pure TypeScript in `packages/shared`. Everything later sections import comes from here.

t3code sources (HEAD `9fee7d719e`): `packages/shared/src/mediaPreview.ts`, `video.ts`, `image.ts`, `markdownLinks.ts:342-474`, `generatedImageMarkdown.ts`, `packages/client-runtime/src/mediaReference.ts`.

### Task 1.1: media types and protocol constants

**Files:**
- Create: `packages/shared/src/types/media.ts` (types exactly as in `00-design.md` → Wire types)
- Modify: `packages/shared/src/types/sdk.ts` (`SdkUserMessageItem.attachments?`, `SdkToolCallItem.outputImages?`, `SdkSessionPromptPayload.attachments?`)
- Modify: `packages/shared/src/constants.ts` (`MSG.MEDIA_URL_CREATE`, `MSG.ATTACHMENT_UPLOAD_CREATE`, `MEDIA_LIMITS`; `MOBILE_PROTOCOL_VERSION` stays 1, see `00-design.md` → Capability), `packages/shared/src/types/system.ts` (`SystemInfo.media?: { version: 1 }`), the SDK snapshot meta type (`imageInput?: boolean`)
- Modify: `packages/shared/src/index.ts` (exports)

**Interfaces — Produces:**
- `SdkMediaResource`, `MediaUrlCreatePayload`, `MediaUrlCreateResponse`, `AttachmentUploadCreatePayload`, `AttachmentUploadCreateResponse`, `SdkImageAttachment`, `SdkOutputImage`.
- `MEDIA_LIMITS = { urlTtlMs: 3_600_000, urlRefreshMs: 1_800_000, uploadTtlMs: 600_000, maxOutputImages: 8, maxImageBytes: 10 * 1024 * 1024, maxAttachments: 10, pendingSweepMs: 86_400_000, maxToolImageBytesPerItem: 32 * 1024 * 1024, maxPendingPerSession: 20, maxPendingBytesPerSession: 100 * 1024 * 1024, storeBudgetBytes: 1024 * 1024 * 1024 } as const`.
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
- `mediaMimeType(pathOrUrl: string): string | null` (reads `data:` headers; for URLs uses the pathname; decodes; basename extension)
- `mediaKindFromPath(pathOrUrl: string): "image" | "video" | "audio" | null`
- `isSendableImageMime(mime: string): boolean`
- `sniffImageMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null` (magic bytes; port t3 `image.ts`)
- `readImageSize(bytes: Uint8Array): { width: number; height: number } | null` for png/jpeg/gif/webp headers (port from t3 server `imageMime.ts` / `MessageMediaSizes.ts`; header bytes only)

Tests: `.PNG` upper case → image; `https://x.test/a.mp4?x=1` → video; `data:image/webp;base64,…` → `image/webp`; `/a/b.txt` → null; `sniffImageMime` on the 8 PNG signature bytes; `readImageSize` on a 1×1 PNG and a 2×3 JPEG fixture built in the test.

- [ ] Steps: failing tests → implement → `bun test packages/shared/src/utils/media-kind.test.ts` → commit `feat(shared): media kind tables and image header readers`.

### Task 1.3: markdown image source classification

**Files:**
- Create: `packages/shared/src/utils/markdown-media.ts`, test beside it.

Port t3 `markdownLinks.ts:342-474` (`normalizeMarkdownLinkDestination`, `splitMarkdownLinkSearchAndHash`, `markdownDestinationHostPath`, `classifyMarkdownImageSource`, `shouldRenderMarkdownImageAsFileLink`) and `generatedImageMarkdown.ts` (`appendGeneratedImageEmbeds`).

**Produces:**
- `type MarkdownMediaSource = { kind: "direct"; uri: string } | { kind: "file"; path: string; fragment: string } | { kind: "blocked" }`
- `classifyMarkdownMediaSource(src: string): MarkdownMediaSource` — takes the **raw, undecoded** destination and classifies it once: split query and fragment first, then percent-decode only the path (so `%23` and `%3F` stay literal characters of the name); `http(s):`, `data:`, `blob:`, `//` → direct (`//` stays; clients prefix `https:`); `file:` URL and absolute POSIX/Windows paths → file (percent-decoded, query/hash stripped, fragment kept); other schemes, `~/`, `#…`, `?…`, empty → blocked; **relative paths → file with the relative path** (the backend resolves them against the session cwd, so clients need no workspace root).
- `isMediaLinkTarget(href: string): boolean` — true when `classifyMarkdownMediaSource(href)` is not blocked and `mediaKindFromPath` is image or video (used for "link to an image opens the viewer").
- `appendGeneratedImageEmbeds(markdown: string, paths: string[]): string` — t3 behaviour: skips paths already embedded, closes an unclosed fence first, forward slashes, percent-encodes `%?#&\` and spaces via `<…>` destinations.
- `markdownImageSources(markdown: string): string[]` — every image destination in document order, for galleries. Use `remark-parse` + `unist-util-visit` if `packages/shared` already depends on them; otherwise a scanner over `![alt](dest)` / `![alt](<dest>)` that skips fenced and inline code. Check `packages/shared/package.json` first; do not add a parser dependency to `shared` for this.

Tests (Review Focus 1): `</tmp/a b/shot%231.png>` → `{ kind: "file", path: "/tmp/a b/shot#1.png", fragment: "" }` (a literal `#` in a name must be percent-encoded, as t3 does); `</tmp/a.png#x>` → path `/tmp/a.png`, fragment `#x`; `file:///tmp/%C3%A9.png` → `/tmp/é.png`; `C:\x\y.png` → file; `~/a.png` → blocked; `javascript:x` → blocked; `img/a.png` → file `img/a.png`; `appendGeneratedImageEmbeds("```\ncode", ["/t/a b.png"])` closes the fence, then appends an embed whose destination classifies back to `/t/a b.png`; an already-embedded path is not appended twice; `markdownImageSources` ignores images inside code fences.

- [ ] Steps: failing tests → port → `bun test packages/shared/src/utils/markdown-media.test.ts` → `bun run --cwd packages/shared typecheck` → commit `feat(shared): classify markdown media sources (from t3code)`.
