# Round 1 triage (gpt-6.2-sol)

- B1 `reader` crosses bounds but passes ratio: confirmed (plausible; existing drawing). Folded: passing drawings are never touched; bounds guard applies to fitted drawings only.
- B2 pen-icons modules test fails if masters change without regenerating: confirmed (`packages/pen-icons/src/modules.test.ts:5`). Folded: regeneration moved into Section 1.
- B3 main/ may not write product paths: confirmed (`AGENTS.md` clone table, Syncing). Folded: Section 2 simulates adoption in scratch worktrees; Section 3 adopts in each product clone after gate 2; `git pull --ff-only`.
- M1 `ref/pen` is only an estimate; overflow clipped by viewport: confirmed (strokes fixed, resample). Folded: padded canvas, iterate, store origin/scale/translate.
- M2 parser splits inside parentheses; filled references; name casing: confirmed (`taskflow-art.ts:698`, `:832`). Folded.
- M3 sparse table vs "missing entry fails"; guard location not run by required tests: confirmed (`scripts/test/select.ts`, `export.test.ts`). Folded: full table, `FIT_EXEMPT`, guard in `packages/pen-icons/src/`, shared folder registry.
- M4 BST/Rookshade generate from their own copies; BST generator has no --check: confirmed (`generate-pen-icons.ts:5-9`). Folded: copy step, second-run no-diff.
- M5 BST gallery manifest replaces per case: accepted (not re-verified line by line; harmless to follow). Folded: separate roots per revision.
- M6 website consumes pen-icons; Taskflow captured only after push: confirmed (`web/bearingkind/src/slices/*/view.ts`). Folded: website + Taskflow captured in Section 2.
- m1 pin raster pipeline, stable fixture, formatter: accepted. Folded.
- m2 base diff for byte identity: accepted. Folded.
- m3 preview id collisions; importing taskflow-preview writes HTML: accepted. Folded (`<img>` data URIs; `taskflow-uses.ts`).
