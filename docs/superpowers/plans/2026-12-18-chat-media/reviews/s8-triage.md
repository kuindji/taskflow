# Section 8 review triage (mobile media in the chat)

Sol (`gpt-6.2-sol`, Mode B, diff of 980ed3c0 da879eb3 dbe3d78b f4aeb396), 2026-12-18: 7 major + 3 minor. All verified against the code and accepted; fixed in d9b66606 (failing test first where a pure test was possible).

| # | Sev | Finding | Verdict | Fix / test |
|---|---|---|---|---|
| 1 | M | A request for revision r2 joined r1's in-flight download and got r1's file | accepted | URL lookup coalesced per (session, item), downloads per (session, item, revision); "a new revision arriving during the old download gets its own file" |
| 2 | M | Releasing the original's pin could evict the new thumbnail before the caller pinned it | accepted | `localOriginalFor`/`localThumbnailFor` return leased files (`release()`); public `pin` removed; "a thumbnail made under budget pressure is returned alive and leased". In-flight downloads still don't count toward the 500 MiB budget (size unknown until done) |
| 3 | M | A stale download after A → B → A deleted the new A file; switching machines left the old folder until a chat mounted | accepted | generation in file names, stale jobs never delete indexed paths; `useMediaMachine()` in `App.tsx` follows the connection; "a stale download finishing after A → B → A leaves the new A file alone". Old downloads are discarded, not cancelled |
| 4 | M | Native thumbnail pins outlived their renderer | accepted | `lib/keyed-leases.ts` (pins per renderer key, released on key change/unmount, late completions released) + 4 tests |
| 5 | M | The first mint of a new image remounted the renderer (killed a playing video); also seen on the simulator | accepted | `nextRendererKey` / `readyRevisions`: key changes only on a new generation, cache appearing, or a changed revision of an item already seen; 5 tests |
| 6 | M | The 1 MiB SVG cap applied after a full download | accepted | per-item cap into the download (1 MiB SVG, also for `image/svg+xml` responses, while receiving); 3 tests |
| 7 | M | `cachePolicy="memory-disk"` kept expo-image disk copies outside the budget | accepted | `cachePolicy="memory"`, source = the scoped thumbnail URI (device trace only) |
| 8 | m | Failed audio items left a dead play button | accepted | `status.error` / `isLoaded` handled; failure → `MediaUnavailable` (device trace only) |
| 9 | m | `%89PNG` data URIs threw in `decodeURIComponent` | accepted | `lib/data-uri.ts` decodes `%HH` to bytes, capped while decoding; 6 tests |
| 10 | m | Viewed-images grid could form 3 columns on iPad | accepted | rows of two (`viewedRows`); "viewed images pair into rows of two" |

## Simulator check (TF iPhone, iOS 27, 2026-12-18)

Sandbox backend + Claude session replying with a test markdown file. Seen working: viewed-image grid under the work group, block PNG, SVG (sanitised), list/inline image, table image, linked thumbnail, remote `https` image, audio row (plays to the end), audio link → sheet, a path with a space and `%23`. A literal `#` in a path is a fragment by design (Review Focus 1), so `photo#1.jpg` shows "Image unavailable".

Found and fixed on the simulator (57a770a4, before the review fixes):
- The fork also asks `resolveImageSource` about image paragraphs the custom block owns, and logs every rejection as a red dev error. Now block placements and failures resolve `{ uri: "" }` (silent placeholder; still never `undefined`). `rendererOwnsImage` + tests.
- SVG frames ignored the SVG's size (drawn unscaled in a full-width frame). `svgViewport` sizes from width/height/viewBox and adds a viewBox; tests. Later: its replacement is sliced, not `String.replace` (a `$'` in the tag text would expand); test.
- cb801f43: the Swift module did not compile (duplicate `properties` binding).

Not checked yet: taps (the viewer is a no-op until Section 9), video (no sample), reconnect re-resolve, a machine switch, the collage (no attachments yet; Section 10).
