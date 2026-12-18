# Section 4b: client core shared by desktop and mobile

DOM-free and React-Native-free TypeScript in `packages/session-ui/src/media/`, exported from `packages/session-ui/src/core.ts` (the platform-neutral surface the mobile app imports). Sections 5–10 consume only what this section produces.

t3code sources: `packages/client-runtime/src/state/assets.ts` (refresh every 30 min, keep the shown URL, `fileRevision` reuse), `assetUrlMinter.ts` (6 in flight per environment), `state/attachments.ts`, `apps/web/src/components/chat/TimelineUserMessageRow.logic.ts` (`loneImageFrameSize`), `apps/mobile/src/lib/filePreviewGallery.ts`, `features/threads/messageImageGallery.ts`.

### Task 4b.1: media URL cache

**Files:** Create `media/media-url-cache.ts` (+ test).

**Produces:**
```ts
type MediaUrlState =
  | { status: "loading"; url: null }
  | { status: "ready"; url: string; revision?: string; width?: number; height?: number; expiresAt: number }
  | { status: "unavailable"; url: null; reason: "not-found" | "forbidden" | "not-media" | "unsupported" | "offline" };
createMediaUrlCache(opts: { transport: SdkTransport; origin: string; supported: boolean;  // hosts rebuild the cache when origin OR supported changes
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void; maxInFlight?: number }): MediaUrlCache;
interface MediaUrlCache {
  get(sessionId: string, resource: SdkMediaResource): MediaUrlState;            // pure read, never requests
  retain(sessionId: string, resource: SdkMediaResource): () => void;           // subscribe-and-schedule; release on unmount
  subscribe(listener: () => void): () => void;                                  // for useSyncExternalStore
  /** Resolves with the retained entry's URL and revision once ready (sharing its in-flight request); used by the phone's file cache. */
  whenReady(sessionId: string, resource: SdkMediaResource): Promise<{ url: string; revision?: string; width?: number; height?: number }>;  // holds a temporary retain if none exists (sharing any in-flight mint), released when it settles
  mintFresh(sessionId: string, resource: SdkMediaResource, opts?: { download?: boolean }): Promise<{ url: string; revision?: string; width?: number; height?: number }>;  // absolute URL, never cached (viewer, Save, local file cache)
  reportLoadError(sessionId: string, resource: SdkMediaResource): void;
  dispose(): void;
}
```
Rules: `retain` mints if needed and schedules a background re-mint at `issued + max(60 s, min(ttl / 2, ttl − 5 min))` (ttl = `expiresAt − issued`) while retained, keeping the shown URL until the new one is ready (Review Focus 2); one request per resource key at a time (Review Focus 5); ≤ 6 in flight; `supported: false` or an error whose message starts with `No handler for message type` → every state `unsupported`, no requests (Review Focus 3); `forbidden`/`not-found`/`not-media` are permanent until `dispose`; network errors → `offline`, retried when `transport.onReconnect` fires; `reportLoadError` re-mints once, a second error within 10 s → `unavailable`. The host disposes and rebuilds the cache when the origin changes.

Tests (fake transport, clock, timers): two `retain`s → one request; a 7th concurrent mint waits; a retained resource re-mints at 30 min with no `get` call and swaps the URL; an unretained one does not; with a 120 s TTL a retained resource re-mints every 60 s and never more often; `No handler for message type: media:url-create` → `unsupported`, no further requests; an offline failure retries on reconnect; `reportLoadError` twice → `unavailable`; `mintFresh` always requests; `whenReady` on a retained resource issues no extra request.

- [ ] failing tests → implement → `bun test packages/session-ui/src/media/media-url-cache.test.ts` → commit `feat(session-ui): signed media URL cache`.

### Task 4b.2: attachment drafts

**Files:** Create `media/attachment-drafts.ts` (+ test).

**Produces:**
```ts
type AttachmentDraft = { localId: string; name: string; mimeType: string; sizeBytes: number; previewUri: string;
  state: "uploading" | "ready" | "failed"; attachmentId?: string; error?: string };
type UploadFn = (url: string, body: unknown, mimeType: string, sizeBytes: number, signal: AbortSignal) => Promise<void>;
createAttachmentDrafts(opts: { transport: SdkTransport; origin: string; sessionId: string; upload: UploadFn }): {
  add(file: { name: string; mimeType: string; sizeBytes: number; body: unknown; previewUri: string }): { localId: string } | { error: string };
  remove(localId: string): void; retry(localId: string): void;  // the pending id is recorded as soon as the reservation reply arrives; remove/dispose discard it whatever state the upload is in, also when the id arrives after removal
  list(): AttachmentDraft[]; subscribe(l: () => void): () => void;
  readyIds(): string[] | null;   // null while any draft is uploading or failed
  clear(): void;   // after a successful send: forget drafts (they were claimed)
  dispose(): void; // aborts in-flight uploads, discards uploaded-but-unsent ones (ATTACHMENT_DISCARD), ignores late results; callers revoke preview URIs
}
canSendPrompt(text: string, drafts: AttachmentDraft[]): boolean;   // text non-blank, or ≥1 draft and all ready
```
Tests: an 11th image → `"Up to 10 images per message"`; a TIFF → `"PNG, JPEG, GIF or WebP only"`; a 4 MiB file → `"Images must be 3.75 MB or smaller"` (the composer downscales before `add`, so this only shows for images it couldn't shrink); a batch over 20 MiB → `"Too much image data for one message"`; `readyIds` null while uploading; a failed upload keeps the draft with its error and `retry` re-uploads; `canSendPrompt("", [ready])` true, `("", [])` false, `("hi", [uploading])` false; `dispose` aborts an in-flight upload's signal, discards a ready draft through `ATTACHMENT_DISCARD`, and a result arriving afterwards changes nothing; `remove` of a ready draft discards it; `remove` before the reservation reply discards the id when it arrives; `remove` while the POST is in flight discards it; each upload requests a fresh upload URL right before transferring.

- [ ] failing tests → implement → run → commit `feat(session-ui): composer attachment drafts`.

### Task 4b.3: gallery and sizing helpers

**Files:** Create `media/media-items.ts`, `media/lone-image-frame.ts` (+ tests).

**Produces:**
- `type MediaItem = { key: string; name: string; kind: "image" | "video" | "audio"; source: { kind: "direct"; uri: string } | { kind: "resource"; resource: SdkMediaResource } | { kind: "local"; uri: string }; isSvg: boolean; path?: string }` — `local` is a client-side file (composer drafts, picker results), never classified as a backend path.
- `mediaItemFromDestination(dest: string, opts?: { name?: string; kind?: "image" | "video" | "audio" }): MediaItem | null` — the one item factory for markdown images, links to media, direct URLs and file paths. Image embeds pass `kind` from the extension or default `"image"`, so `![](https://host/render?id=42)` is an image; plain links infer the kind from the extension (null when blocked or not media).
- `localMediaItem(uri: string, name: string, mimeType: string): MediaItem` — drafts.
- `markdownImageSources(markdown: string): string[]` — image destinations in document order, **including reference-style images** (`![a][ref]` resolved through definitions), parsed with `unified` + `remark-parse` + `remark-gfm` (add them to `packages/session-ui/package.json` explicitly; they are already in the tree through `react-markdown`); code fences ignored.
- Viewed and generated paths become items through `mediaItemFromFilePath(path)` (literal name, `fileMediaMimeType`), never through the URL classifier; `![](</tmp/shot%231.png>)` and a viewed `/tmp/shot#1.png` reach the same resource.
- `messageMediaItems(input: { markdown?: string; attachments?: SdkImageAttachment[]; viewedPaths?: string[]; outputImages?: { itemId: string; images: SdkOutputImage[] }[]; generatedImages?: { path: string }[] }): MediaItem[]` — document order, de-duplicated by `key`; markdown sources via `markdownImageSources` + `mediaItemFromDestination`.
- `galleryAt(items: MediaItem[], tapped: MediaItem): { items: MediaItem[]; index: number }` — when `tapped` is not in `items` (a link-only message), it is inserted at the front.
- `loneImageFrameSize(natural: { width: number; height: number } | null, maxHeight = 192): { width: number; height: number }` (port: ≤ 192 tall, never upscaled, ≥ 24 wide; unknown size → 192×192).
- `fitImageBox(natural, availableWidth, max = 480): { width: number; height: number }`.

Tests: three markdown images + one attachment → four items in order; the same path twice → one item; a blocked source is skipped; `galleryAt` index; `galleryAt` for a link-only message returns `[tapped]` at index 0; an audio link yields an `audio` item; generated images follow the markdown images; `![](https://host/render?id=42)` yields an image item; a link to the same URL yields nothing; `localMediaItem` produces a `local` source; a message mixing an inline and a reference-style image yields both; images in a fenced block are ignored; `loneImageFrameSize` tall, wide, tiny and unknown cases; `fitImageBox` never upscales.

- [ ] failing tests → implement → run → commit `feat(session-ui): media gallery and sizing helpers`.
