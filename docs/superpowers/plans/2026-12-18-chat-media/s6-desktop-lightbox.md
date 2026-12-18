# Section 6: desktop lightbox and media actions

t3code sources: `apps/web/src/components/chat/ExpandedImageDialog.tsx` (dialog, keys `:224-244`, wrap-around prev/next, backdrop close only for a press that starts and ends on it, focus return `:150-161`), `chat/ZoomableImage.tsx` (scroll-based zoom, `MAX_ZOOM = 8`, fit `min(1,…)`, SVG may scale up, anchor-preserving `changeZoom :149-165`, ctrl+wheel pinch `:170-187`, click toggles fit ↔ 2×, drag pans with a 4 px click threshold, keys `+ = - 0` and arrows, `aria-live` zoom %), `chat/markdownImageGallery.ts` (WeakMap registry, gallery scope `closest("[data-image-gallery]") ?? closest(".chat-markdown")`), `media/MediaActions.tsx` + `media/mediaContent.ts` (save via blob download, copy image as PNG via canvas, copy path/URL), `media/OpenMediaLink.tsx`.

UI kit: session-ui already depends on `radix-ui`; use its `Dialog` (no Base UI). No i18n.

### Task 6.1: ZoomableImage

**Files:** Create `packages/session-ui/src/media/ZoomableImage.tsx` (+ test of the pure zoom math in `zoom-math.ts`).

**Produces:** `ZoomableImage({ src, alt, isSvg, onNaturalSize? })` with an imperative `pan(dx, dy): boolean` handle; `zoom-math.ts` exports `fitScale(natural, viewport, isSvg): number` and `anchoredScroll(prev, next, anchor): { left: number; top: number }`.

Tests: `fitScale` never exceeds 1 for raster and may for SVG; `anchoredScroll` keeps the anchor content point under the cursor for a 1→2 zoom.

- [ ] failing tests → port → run → commit `feat(session-ui): zoomable image (from t3code)`.

### Task 6.2: gallery and lightbox dialog

**Files:** Create `media/gallery.ts` (registry + `galleryFor(element, item)`), `media/MediaLightbox.tsx`; Modify `MediaContext.tsx` (`openViewer(item, element?)` opens the lightbox with the gallery of the clicked element's scope; markdown roots get `className="chat-markdown"`, the viewed-images strip and attachment collages set `data-image-gallery`).

Lightbox: header with name, `(i/n)`, Close; prev/next chevrons when n > 1; keys ←/→ (pan first when zoomed), Esc; video items play in `<video controls autoplay>`; a failed image shows "Image unavailable" and, for direct http(s) originals, an "Open original" button. Mint-backed items re-mint on open (`cache.refresh` when the URL is older than `urlRefreshMs`).

Tests (`MediaLightbox.test.tsx`): clicking the second of three images in one message opens at `(2/3)`; ArrowRight on the last wraps to `(1/3)`; Esc closes and focus returns to the image; images in a different message are not in the gallery.

- [ ] failing tests → implement → run → commit `feat(session-ui): image lightbox with per-message gallery`.

### Task 6.3: media actions menu

**Files:** Create `media/MediaActions.tsx`, `media/media-download.ts` (+ test for the pure parts).

Right-click (and Shift+F10 / ContextMenu key) on a chat image or in the lightbox: "Copy image" (canvas → PNG, `navigator.clipboard.write([new ClipboardItem({"image/png": promise})])` started inside the gesture; cap 64 MP), "Save image" / "Save video" (fresh mint with `download: true`, then an `<a download>` click), "Copy path" (file resources) or "Copy URL" (direct), "Open in editor" (file resources, through `onOpenFile`). Use radix `ContextMenu`.

Tests: the menu for a file image lists Copy image, Save image, Copy path, Open in editor; for a direct URL it lists Copy URL and no Open in editor; Save requests a mint with `download: true`.

- [ ] failing tests → implement → run → commit `feat(session-ui): copy, save and open actions for chat media`.

Manual check (Section 11 repeats it): in the Electron app, Copy image puts a PNG on the macOS clipboard (paste into Preview → New from Clipboard).
