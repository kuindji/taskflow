# Section 2 standard review, round 2

**Verdict — Changes required**

Level 1 review of `6c5e759e852a56514d5a0ec85f7d1d682ec77e0a..0b36473e9f4189075f353d30ebcf39413c0206bf`, including the owner-approved snapshot fingerprint and the two other round 1 fixes.

## Findings

### P1 — A failed duplicate call consumes the successful call’s render

Two calls in the same session submit identical arguments. The first publishes successfully, the local image disappears, and the second fails before publishing. If the second call’s failure arrives first without a render ID, the resolver drains by raw input and consumes the first call’s record. The successful call then loses its inline page even when its completion includes the correct render ID. The HTML file remains in the media store. [Failure resolver](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/tool-render.ts:51) · [Ledger consumption](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/render-ledger.ts:90) · [Review Focus 2](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render.md:79)

I reproduced this independently with the real publisher, media store and resolver for both inline HTML and file-backed input. After the first publish, I removed its SVG and retried the same arguments. The second publish returned `images_missing`. I delivered that failed completion before the first call’s successful completion with its structured reference. The successful completion resolved to `undefined` in both cases. The current Section 2 rule explicitly drains failed calls by input when the ID is absent, so correcting it requires a plan decision. An ID-only drain for failures would preserve the successful sibling. [Section 2 completion rule](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render/s2-backend-render.md:124)

### P2 — Entity-encoded separators leave local `srcset` candidates out of the snapshot

A page can use valid HTML character references for descriptor spacing or candidate separators, such as `<img srcset="/tmp/a.svg&#32;1x, /tmp/b.svg&#32;2x">` or `<img srcset="/tmp/a.svg 1x&#44; /tmp/b.svg 2x">`. The scanner splits the raw attribute on literal whitespace and commas, then decodes each URL span. An encoded space keeps the descriptor inside the putative URL, so the extension check skips it. An encoded comma makes the descriptor loop skip the next candidate. Publish succeeds and the affected image remains an absolute URL path in the served page, where the viewer cannot retrieve the source file. [Attribute and candidate parsing](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/inline-images.ts:58) · [Section 2 inlining contract](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render/s2-backend-render.md:75)

I published all three forms with two real SVG files. The repository’s installed HTML parser decoded the literal and entity-encoded forms to the same attribute value. The stored pages contained two inlined images with literal separators, zero with encoded spaces, and one with the encoded comma. Parse candidates using decoded delimiters while mapping URL spans back to the original markup so rewriting preserves descriptors and separators.

## Verification

- Changed an SVG between two successful publishes with identical arguments, for both inline HTML and file-backed input. The stored files differed, a completion without an ID returned no render, and both records still resolved by ID. Identical prepared snapshots resolved oldest first.
- Verified literal `srcset` density and width descriptors, descriptorless lists, mixed remote and local candidates, `file://` paths with an SVG fragment, and an unquoted `src`. The focused tests also covered missing or forbidden candidates and the prepared-page budget.
- Measured Bun managed heap after forced GC with eight untaken 16 MiB sources. Heap was 0.63 MiB before recording, 0.78 MiB with the records held, and 0.67 MiB after forgetting the session. A truncated-input lookup still matched its copied Unicode tail.
- All 191 tests across 17 backend files passed in separate Bun processes, including signed URL buckets, fullscreen streaming and descriptor cleanup, and compaction, replay and deletion through the media flow. Repository typecheck and committed diff whitespace checks passed. The review exercised the backend directly.
