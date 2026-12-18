# Section 6: desktop lightbox and media actions

t3code sources: `apps/web/src/components/chat/ExpandedImageDialog.tsx` (keys `:224-244`, wrap-around prev/next, backdrop close only for a press that starts and ends on it, focus return `:150-161`), `chat/ZoomableImage.tsx` (scroll-based zoom, `MAX_ZOOM = 8`, fit `min(1,…)`, SVG may scale up, anchor-preserving `changeZoom :149-165`, ctrl+wheel pinch `:170-187`, click toggles fit ↔ 2×, drag pans with a 4 px click threshold, keys `+ = - 0` and arrows, `aria-live` zoom %), `media/MediaActions.tsx` + `media/mediaContent.ts`, `media/OpenMediaLink.tsx`.

UI kit: session-ui already depends on `radix-ui`; use its `Dialog` and `ContextMenu`. No i18n.

**Consumes:** Section 4b `MediaItem`, `MediaUrlCache.mintFresh`; Section 5 `useSessionMedia().openViewer`.

### Task 6.1: ZoomableImage

**Files:** Create `media/ZoomableImage.tsx`, `media/zoom-math.ts` (+ test).

**Produces:** `ZoomableImage({ src, alt, isSvg })` with an imperative `pan(dx, dy): boolean`; `fitScale(natural, viewport, isSvg): number`, `anchoredScroll(prev, next, anchor): { left: number; top: number }`.

Tests: `fitScale` ≤ 1 for raster, may exceed 1 for SVG; `anchoredScroll` keeps the anchor point under the cursor for a 1 → 2 zoom.

- [ ] failing tests → port → run → commit `feat(session-ui): zoomable image (from t3code)`.

### Task 6.2: lightbox

**Files:** Create `media/MediaLightbox.tsx` (+ test); Modify `MediaContext.tsx` (`openViewer(items, index)` opens it).

Opening mints a fresh URL for each resource item as it becomes current (`mintFresh`); direct items use their URI. Header: name, `(i/n)`, Close; chevrons when n > 1; ←/→ (pan first when zoomed), Esc; video items `<video controls autoplay>`, audio `<audio controls>`; a failed image shows "Image unavailable" and, for http(s) originals, "Open original".

Tests: opening the second of three items shows `(2/3)`; ArrowRight on the last wraps to `(1/3)`; Esc closes and focus returns to the opener; each resource item is minted with `mintFresh` once when shown.

- [ ] failing tests → implement → run → commit `feat(session-ui): image lightbox with per-message gallery`.

### Task 6.3: media actions menu

**Files:** Create `media/MediaActions.tsx`, `media/media-download.ts` (+ test).

Right-click (and Shift+F10 / ContextMenu key) on a chat image or in the lightbox:
- **Copy image:** `fetch` the bytes (the media route sends CORS), `createImageBitmap` → canvas → PNG blob, `navigator.clipboard.write([new ClipboardItem({ "image/png": promise })])` started inside the gesture; cap 64 MP. For a direct third-party image the fetch may fail on CORS: the item is then disabled with the tooltip "This site doesn't allow copying".
- **Save image / Save video:** `mintFresh(…, { download: true })`, fetch → blob → object URL → `<a download>`; a third-party URL without CORS opens in the browser instead.
- **Copy path** (file resources) or **Copy URL** (direct). **Open in editor** (file resources, `onOpenFile`).

Tests: menu for a file image lists Copy image, Save image, Copy path, Open in editor; a direct URL lists Copy URL and no Open in editor; Save requests `mintFresh` with `download: true`; a CORS failure disables Copy image.

- [ ] failing tests → implement → run → commit `feat(session-ui): copy, save and open actions for chat media`.
