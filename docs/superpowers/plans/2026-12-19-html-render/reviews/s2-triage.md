# Section 2 review triage

## Round 1 — Changes required; owner gate

Reviewed scope: `6c5e759e..631383e9`. Reviewer: Sol 6.2 (high), T3 delegate. Parent independently reproduced all three findings against the committed implementation; none is dismissed.

1. **P1 confirmed — source equality does not imply snapshot equality.** Published the same path/title/height twice, changing its SVG from red to blue in between. Stored snapshots differ; resolving the newer completion without a reported ID returns the older render. The current implementation follows the section's source-hash tie-break literally. A separate fingerprint of prepared bytes is required to distinguish these candidates. This changes the specified ledger interface/decision rule and therefore triggers the strict plan gate.
2. **P2 confirmed — srcset and unquoted src skipped.** With a real SVG, both forms return unchanged HTML and an empty missing list. The fix is within the existing src/srcset inlining contract; add test-first coverage for candidates/descriptors, unquoted values, missing/forbidden images and byte budgets.
3. **P2 confirmed — substring retains full source.** Eight 16 MiB source strings recorded in a fresh ledger: forced-GC Bun heap 2.94 MiB before, 130.95 MiB held, 2.95 MiB after forget. The pinned upstream copies its tail using a utf16le Buffer round trip. This fix restores the intended bounded tail without a contract change.

No production fixes made after the gate was identified. Section 3 must not start.

### Proposed owner decision

Approve adding `snapshotHash: string` to `HtmlRenderSource`, computed from the exact prepared bytes written by publish. Preserve the existing source hash and copied 8,000-character tail for matching raw/truncated input. When several entries match, return the oldest only if all snapshot hashes agree; otherwise return null without consuming any entry. Reported-ID lookup remains authoritative. Add integration tests for same arguments with changed local image bytes (path and inline HTML), including ambiguous no-ID lookup leaving both entries available by ID, plus identical prepared snapshots retaining oldest-first behavior.

On approval, update Section 2's interface/rule and apply all three fixes test-first with Sol 6.1 high; rerun affected checks and request a fresh Sol 6.2 review carrying these findings.

## Owner approval and fixes

Owner approved the snapshot fingerprint amendment and all three fixes. Base before edits: `14be29913b01911bac2af71d9fd6d285d1799506`.

- Added required `HtmlRenderSource.snapshotHash`, SHA-256 of prepared stored bytes. Source hash still matches raw input; snapshot hashes control ambiguous candidate equivalence. Updated the approved Section 2 contract. New service regression fails on the old code, then passes for both inline and path sources with changing local images, ID recovery without consumption, and identical snapshots oldest first.
- Added attribute-aware spans for src/srcset, merged with the ported matcher without overlapping replacements. Preserves descriptors, percent/entity path processing and SVG fragments; only recognized image extensions enter the bounded reader. New regression fails before the fix and passes for quoted srcset, unquoted src, missing/forbidden candidates, byte budget enforcement, and remote/data/text contexts.
- Copied the bounded tail with upstream's utf16le Buffer round trip. New forced-GC regression retained about 64 MiB on old code and passes with a generous 16 MiB ceiling after the fix.
- All 191 tests across 17 backend files pass, each file in its own process. Repository typecheck, scoped lint with the worktree ignore removed, scoped formatting, and whitespace checks pass. Parent reproduction now yields no incorrect older-render attachment, and srcset/unquoted src are rewritten.
- Fresh Sol 6.2 review required before Section 3.

## Round 2 — Changes required; failure-drain owner gate

Scope through `0b36473e`. Reviewer Sol 6.2 independently verified the prior snapshot and memory fixes. Parent reproduced both new findings against the committed code:

1. **P1 confirmed — failed duplicate consumes a successful sibling.** For both inline and path inputs, publish once, remove its SVG, and repeat the same arguments: second publish returns images_missing. Delivering its failed completion without an ID consumes the first record through input fallback. The first successful completion then returns undefined even with its correct structured render ID. Section 2 completion rule 4 explicitly prescribes this fallback; changing it triggers the chain's plan gate.
2. **P2 confirmed — entity-encoded srcset separators.** Two real SVG candidates with literal separators inline twice. Replacing descriptor spaces with `&#32;` inlines zero; replacing the candidate comma with `&#44;` inlines one. All three return missing: []. Decode delimiters before parsing candidates while mapping replacement spans back to original markup. This is within the existing image inlining contract.

No production changes made after detecting the gate.

### Proposed owner decision

Amend completion rule 4: for failed/isError calls whose previous status is not completed/failed, drain only when a valid reported render ID is present, via take({ reportedRenderId }); when no valid ID is reported, do not call take. Never drain failures by input. Preserve existing attached references and repeated terminal behavior. Unidentified failed publishes remain bounded by the ledger's 64-entry/session cap and session cleanup.

After approval, apply this rule and fix entity-aware srcset tokenization test-first with Sol 6.1 high. Regression cases: successful publish plus duplicate pre-publish failure arriving first for inline/path input; failed no-ID calls make no ledger lookup; failed ID calls drain only that ID; repeated terminal events still do not drain again; encoded spacing/comma forms inline both candidates with original separators/descriptors preserved and existing byte/read refusals unchanged. Rerun affected checks and obtain fresh Sol 6.2 review before chaining.

## Round 2 owner approval and fixes

Owner approved ID-only failure cleanup and both fixes. Base before edits: `adca1024e21b2a8706c88257a0695fb514ac84b1`.

- Amended completion rule 4 and its tests. Failed/no-ID calls never invoke take; failed calls with a valid reported ID drain only that ID. Attached references and repeated terminal handling retain their previous behavior. New resolver regression and real publisher regression (both path/inline duplicate failure before a successful completion) fail before the change and pass after it.
- Entity references are decoded before srcset tokenization. The existing attribute decoder now optionally reports each reference's raw span; the matcher uses that to map decoded URL boundaries back to original markup without decoding twice. Numeric/hex/named spaces, tabs and commas work; raw descriptors/separators are preserved, including entity syntax. New regression also checks encoded ampersands in paths and missing/forbidden candidates. It fails before the fix and passes after it.
- All 194 tests across 17 backend files pass in separate processes. Repository typecheck, scoped lint with the worktree ignore removed, scoped formatting, and whitespace checks pass. Parent reproduction confirms the successful page survives both duplicate failures, and literal/entity-space/entity-comma forms each inline 2/2 candidates.
- Fresh Sol 6.2 round 3 review required before Section 3.

## Round 3 — P2 confirmed and fixed

Sol 6.2 found decoded non-ASCII whitespace splitting local srcset filenames. Base before edits: `8129d871ed06fe79acae48289af120a11e4b41da`. Parent added a regression with real SVG files containing U+00A0 (`&nbsp;`) and U+202F (`&#8239;`) in their filenames. It reproduced the finding on old code (only one of two images inlined, missing list empty).

Changed both srcset token-boundary checks from JavaScript whitespace to HTML ASCII whitespace (tab, LF, FF, CR and space). The regression now inlines both candidates with descriptors intact; deleting each Unicode-named file reports its full decoded name as missing. No plan amendment or owner gate is needed: this corrects parsing within the existing contract.

All 195 backend tests in 17 files pass in separate processes, along with repository typecheck, scoped lint using the config copy, scoped formatting and whitespace checks. Prior snapshot, memory, failed-duplicate and entity-ASCII-separator regressions remain passing. Fresh Sol 6.2 round 4 review required before chaining.

## Round 4 — P2 confirmed and fixed

Base before edits: `a8d062b26824c1ccac9effb2bc96b975d02bd89a`. Parent reproduced literal U+00A0 in an unquoted image URL using a new real-file regression; the old scanner returned unchanged markup instead of a data URI. This is the earlier whitespace bug in attribute tokenization, before the already-correct srcset candidate loop.

Updated the shared attribute regex to use HTML ASCII whitespace and reused it for attribute image extraction, removing the duplicate scanner. Regression covers both unquoted src and srcset with U+00A0 and U+202F; real files inline, forbidden files are reported, and deleted files report complete paths. The new test failed before the fix and passes after it. No interface or plan change.

All 196 backend tests across 17 files pass in separate processes. Repository typecheck, scoped lint with the config copy, scoped formatting, and whitespace checks pass. Earlier confirmed fixes remain passing. Fresh Sol 6.2 round 5 review is pending.

## Round 5 — Clear; Section 2 complete

Sol 6.2 independently reviewed through `ccaf08a6` and returned **Clear**, with no material defects or non-blocking follow-ups. Verified all prior findings resolved, including real publisher/store scenarios for unquoted Unicode filenames, missing/forbidden paths, entity separators, snapshot ambiguity, copied tails, and failed duplicate ordering. All 196 tests in 17 files, repository typecheck, scoped lint/format and whitespace checks pass. Parent checked the final report against the committed fixes and prior independently reproduced regressions. No additional changes or tests needed after this documentation-only closure. Both owner-approved plan gates are resolved; Section 3 can begin.
