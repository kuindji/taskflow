# Plan review round 2 (gpt-6.2-sol), 2026-12-18

3 blockers, 13 majors. Spot-checked in code by Claude: 5 (`DATA_ITEMS` in data-dir-migrator omits media), 6 (`SdkSessionView.handleSendPrompt(text)`, mobile `Composer.send` returns on empty text, `buildSnapshotMeta` projects fields), 7 (`areSdkTurnItemsEqual` in acp-driver). Others accepted on reading, except where noted.

| # | Finding | Decision |
|---|---|---|
| 1 B | Path checks aren't race-free (ancestors) | **Declined with rationale**: threat model added to 00-design. Adversary = token holder, not local processes (agents already read everything as the same user); macOS has no `openat2`. Canonical path + `O_NOFOLLOW` + fd identity kept; no ancestor-race test |
| 2 B | Authorization checked before async work | Accepted: re-check after open and before upload publish; `sessionContext` covers live (unpublished) sessions (00-design, s2 2.2, s4 4.1) |
| 3 B | Limits not atomic / unbounded | Accepted in part: synchronous reservation ledger (session + instance budgets), idempotent claim, timer sweep, 32 concurrent streams. Declined: per-pairing mint limits and stream deadlines (one owner, few devices) |
| 4 M | Origin rules vs CORS test | Accepted: shared exact matcher, verdict after host validation and before the origin allowlist, provisional host probe-only, uploads behind the data-dir gate (00-design, s2 2.3) |
| 5 M | Data-dir move, pre-transcript owner deletion, instances | Accepted: `sdk-media` in `DATA_ITEMS`, instance-scoped store, session ids captured before owner removal (s2 2.1) |
| 6 M | Send path adapters missing | Accepted: named `handleSendPrompt`, `Composer.send`, `buildSnapshotMeta`, handler validation (s4, s7, s10) |
| 7 M | ACP suppresses image-only updates | Accepted: equality includes `outputImages`, upsert on change, dedupe by hash (s3 3.2) |
| 8 M | Generated images hidden by truncation | Accepted: separate `generatedImages` field, never truncated; provider fixture; CLI check is a compatibility note (s1, s3 3.3) |
| 9 M | Capability publishing | Accepted: desktop backend-store handshake record; mobile controller after its checks + ConnectionProvider (s5 5.1, s8 8.1) |
| 10 M | Link-only message has no item; audio | Accepted: `mediaItemFromDestination`, `galleryAt` inserts the tapped item, audio in `isMediaLinkTarget`, direct images share the wrapper (s1, s4b, s5) |
| 11 M | Native images have no idle refresh | Accepted: every phone image goes through a local file cache (`localImageFor`), so signed URLs never reach the fork; renewal formula with a 60 s floor (00-design, s4b, s8) |
| 12 M | Native downloader bypasses limits | Accepted: same local cache with a receive-time 50 MiB cap; Swift `prepareFile` cancels past 50 MiB (s8, s9) |
| 13 M | Table images, Swift signatures | Accepted: linked thumbnails follow the link; table images are a documented limitation; binding mirrors the pinned Swift signatures (s8, s9) |
| 14 M | Video save buffers in renderer | Accepted: Electron main-process `download-media-url` IPC with origin/path validation; browser navigation; 64 MP check before decode (s6 6.3) |
| 15 M | Capability advertised before attach exists; no abort | Accepted: `media.attachments` flips in 4.2; `UploadFn` takes an `AbortSignal` (00-design, s2, s4, s4b) |
| 16 M | Verification bypasses adapters; fixtures under forbidden root | Accepted: real adapters with scripted peers; fixtures outside config/data dirs plus a negative case (s11) |
