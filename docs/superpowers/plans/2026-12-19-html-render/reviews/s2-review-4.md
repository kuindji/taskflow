# Section 2 standard review, round 4

**Verdict — Changes required**

Level 1 review of `6c5e759e852a56514d5a0ec85f7d1d682ec77e0a..a8d062b26824c1ccac9effb2bc96b975d02bd89a`.

## Finding

### P2 — The attribute scanner skips unquoted image URLs with a literal non-breaking space

An unquoted `<img src=/tmp/chart 2.svg>` or `<img srcset=/tmp/chart 2.svg>` is valid HTML when the character before `2` is U+00A0. The scanner at `inline-images.ts:66` ends the raw attribute value at JavaScript `\s`, so it hands `/tmp/chart` to the extension check. The new ASCII-whitespace rules in the `srcset` candidate loop cannot recover the part of the URL the attribute scanner discarded. Publish succeeds with the original local URL, so the stored snapshot cannot display that image. [Attribute scanner](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/inline-images.ts:66) · [HTML Standard, unquoted attribute values](https://html.spec.whatwg.org/multipage/parsing.html#attribute-value-(unquoted)-state)

I checked both attribute forms with the installed `parse5` parser and then published each through the real service and media store. For both U+00A0 and U+202F, `parse5` preserved the full path, but the stored HTML contained zero image data URIs and retained the original tag. After deleting the source file, all four unquoted cases still published successfully. The quoted `src` controls inlined the real files and returned `images_missing` with the complete decoded paths after deletion. Use HTML ASCII whitespace for the image attribute scanner's separators and add a regression for unquoted values containing literal non-breaking spaces.

## Verification

- The round 3 fix passed through the publisher. Quoted `srcset` values using `&nbsp;` or `&#8239;` both inlined two real SVGs. Removing each Unicode-named file returned `images_missing` with its full decoded path. The inliner tests also verified exact descriptor preservation and the earlier entity-encoded ASCII space, tab, and comma cases.
- The publisher and ledger tests verified that different prepared snapshots from identical inline or path arguments stay ambiguous without an ID, both remain retrievable by ID, and identical snapshots resolve oldest first. The forced-GC regression verified bounded tail retention, and the truncated-input lookup still passed.
- The publisher and resolver tests verified that failed duplicate calls without an ID preserve the successful sibling for both inline and file-backed input. Failures with an ID drain only the named record, and repeated terminal failures leave the ledger alone. The image tests also passed for ordinary unquoted `src`, local `srcset` candidates, and missing or forbidden files.
- All 195 tests across 17 backend files passed in separate Bun processes. Direct integration coverage included signed URL buckets, fullscreen streaming and slot cleanup, restart, compaction, history paging, and URL revocation after session deletion. Repository typecheck, scoped lint and format checks on 33 TypeScript files, and committed diff whitespace checks passed.
