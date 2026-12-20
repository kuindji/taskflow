# Section 2 standard review, round 1

**Verdict — Changes required**

Level 1 review of `6c5e759e852a56514d5a0ec85f7d1d682ec77e0a..631383e9c1ddb52db019531cc4da5768ff59311e` (commits `2ac4b659`, `47205255`, and `631383e9`).

## Findings

### P1 — Changed local images make identical arguments point to different snapshots

Publish a report from the same path twice with the same title and height, regenerating its chart image between calls. If the second completion arrives first without its structured result, the ledger attaches the first report to the second tool row. The service records the original HTML after writing the prepared page. The ledger hashes the original HTML and uses that hash to treat candidates as interchangeable. The equal source hashes hide the fact that the published snapshots contain different chart bytes. This breaks the out-of-order completion guarantee in Review Focus 2.

I reproduced this with the real publisher and resolver. I published a page that referenced a red SVG, overwrote the SVG with a blue one, and republished with the same arguments. I verified that the two stored HTML files embedded the respective SVGs. Resolving the second completion with output `"done"` returned the first render ID. Keep the source hash for matching raw input and compare a separate prepared-content fingerprint when deciding whether multiple candidates are interchangeable. Preserve ID-based lookup for ambiguous snapshots. [Publish preparation](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/html-render-service.ts:60) · [Ledger record](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/html-render-service.ts:99) · [Ledger tie-break](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/render-ledger.ts:86) · [Review Focus 2](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render.md:79)

### P2 — Responsive local image candidates are silently skipped

The matcher recognizes a whole quoted path or a CSS `url()`. It misses valid HTML such as `<img srcset="/tmp/one.svg 1x, /tmp/two.svg 2x">` and `<img src=/tmp/one.svg>`. Publishing succeeds without inlining the images or reporting them missing. The viewer then resolves the unchanged absolute URL path against the serving origin and cannot display the local image.

I ran all three forms through `inlineLocalImages` with real SVG files in a temporary directory. Quoted `src` became a data URI. The `srcset` list and unquoted `src` were returned verbatim with `missing: []`. The Section 2 interface explicitly includes `srcset`. Recognize these attribute values and individual candidates, preserve the descriptors, and use the existing bounded reader and byte accounting for each path. [Local image matcher](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/inline-images.ts:26) · [Section 2 inlining contract](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render/s2-backend-render.md:70)

### P2 — Untaken ledger records retain entire source pages in Bun

The ledger stores `source.html.slice(-8000)`. In Bun this substring can keep the source string alive. While pages await completion or when results cannot be correlated, retained memory scales with full page size. A single session can retain 64 source strings of nearly 25 MiB each, about 1.56 GiB for ASCII sources alone.

I published eight 16 MiB file-backed pages in one session and left the records untaken. After forced GC, Bun reported heap size growing from 2.45 MiB to 131.01 MiB. Calling `ledger.forget(sessionId)` and collecting again brought it to 3.01 MiB. Copy the retained tail into independently owned storage. The pinned t3code implementation already does this. [Ledger tail and entry limit](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/render-ledger.ts:43)

## Verification

- Independently ran all 15 changed backend test files plus the existing `open-media-file.test.ts` and `task-store-media.test.ts` in separate Bun processes. All 188 tests passed.
- Repository `bun run typecheck` and `git diff --check 6c5e759e 631383e9` passed. Scoped lint and format results come from the implementer’s delivery report.
- Inspected descriptor ownership through fullscreen body completion, read error, cancellation, and HEAD. Route tests passed for streamed bytes and suffix, headers, ignored range and conditional headers, cancellation slot release, and download behavior.
- Verified the existing tests for same-bucket URL reuse and boundary rollover, session isolation, deletion during publish, URL revocation on deletion, and the retained-upsert, metadata checkpoint, and dropped-turn compaction cases through restart and bounded history paging.
