# Section 2 standard review, round 3

**Verdict — Changes required**

Level 1 review of `6c5e759e852a56514d5a0ec85f7d1d682ec77e0a..8129d871ed06fe79acae48289af120a11e4b41da`.

## Finding

### P2 — Entity decoding drops `srcset` images whose filenames contain a non-breaking space

Publish a page with `<img srcset="/tmp/chart&nbsp;2.svg 1x, /tmp/second.svg 2x">` and a real `chart 2.svg` file. The scanner decodes the first URL, then JavaScript `\s` treats the U+00A0 inside its filename as a delimiter. `srcset` only uses ASCII whitespace to delimit URLs. The resulting partial path fails the extension check, so publish succeeds with the original local URL intact and never reports it as missing. A viewer that selects the `1x` candidate cannot load that file from the snapshot. [Candidate scanner](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/inline-images.ts:91) · [HTML Standard, parsing a `srcset` attribute](https://html.spec.whatwg.org/multipage/images.html#parse-a-srcset-attribute)

I reproduced this with two real SVGs through `publish` and read the stored HTML. Both `&nbsp;` (U+00A0) and `&#8239;` (U+202F) left the first candidate untouched and inlined only the second. A percent-encoded filename inlined both. Running the same entity inputs through the `0b36473e` inliner gave two data URIs, compared with one at `8129d871`. Both versions returned an empty `missing` list. Use the HTML ASCII whitespace set for both `srcset` token boundaries and keep using the decoded-to-raw offsets for rewriting.

## Verification

- The owner-approved failure rule preserves the successful sibling for both inline and file-backed input. The resolver tests confirm that no-ID failures skip lookup, valid reported IDs drain only their own records, and repeated terminal failures leave the ledger alone.
- The publisher inlined both images with literal separators, encoded ASCII spaces, and an encoded comma. The inliner suite also verified raw descriptor and separator preservation, encoded ampersands in paths, unquoted `src`, and missing or forbidden candidates.
- Changed local image bytes made otherwise identical inline and file-backed publishes ambiguous without a reported ID. Both records still resolved by ID. Identical snapshots resolved oldest first. The ledger tests verified truncated input matching and bounded retained heap.
- All 194 tests passed across 17 backend files in separate Bun processes. Coverage included signed URL buckets, fullscreen response and stream cleanup, and render persistence through restart, compaction and history paging. Repository typecheck and committed diff whitespace checks passed.
