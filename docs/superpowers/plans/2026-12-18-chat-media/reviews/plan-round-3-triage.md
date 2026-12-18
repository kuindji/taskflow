# Plan review round 3 (gpt-6.2-sol), 2026-12-18

1 blocker, 9 majors, 1 minor. All accepted. Spot-checked by Claude: 1 (`isSessionMobileEligible` awaits owner lookups, `session-lifecycle.ts:2553`), 4 (`buildBoundedItemMetadataCheckpoint`, `task-store.ts:1098/1339`), 5 (`buildFeedRows` assistant projection, `feed-rows.ts:79`).

| # | Finding | Fix |
|---|---|---|
| 1 B | Final authorization check races revocation | async lookup first, synchronous pairing/flags last; closing sessions refused; upload publish in the session mutation fence (00-design, s2, s4) |
| 2 M | Pending quota exhausted by successful sends; claim race | claim renames under a per-id lock, releases the pending slot, keeps a small mapping (s4) |
| 3 M | Unused upload URL stalls deletion | `fence` cancels unused reservations at once and aborts writers (s2) |
| 4 M | Compaction drops media fields | checkpoint builder keeps them, with a compaction test (00-design, s2) |
| 5 M | Mobile rows drop `generatedImages` | carried through `FeedRow` and the memo comparators (s8 8.3) |
| 6 M | Mobile cache ignores capability changes; revision unreachable | cache keyed by `supported` too; `mintFresh` returns revision; local files keyed by machine/session/resource/revision (s4b, s8) |
| 7 M | Native decoder gets full-size originals | ImageIO thumbnail (`makeThumbnail`, new Task 8.1b) after a pixel/frame budget; only thumbnails reach the renderer (00-design, s8) |
| 8 M | Share/Save need local originals; argument order | `localOriginalFor`; `saveToMediaLibrary(uri, mimeType, name)` (s9) |
| 9 M | No route from media embeds to players | `MarkdownMediaBlock` dispatches by kind; `AudioSheet` for audio links (s8) |
| 10 M | Factory drops extensionless images; picker URIs | `kind` option for embeds; `local` source and `localMediaItem` for drafts (s4b, s10) |
| 11 m | No renderer-side host contract for downloads | `SdkSessionHostCallbacks.onDownloadMedia`, wired per pane (s6) |
