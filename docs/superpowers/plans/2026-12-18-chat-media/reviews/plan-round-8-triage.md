# Plan review round 8 (gpt-6.2-sol), 2026-12-18

0 blockers, 5 majors, 1 minor. All accepted and folded. **Plan review stops here** (as in the native-app plan): eight rounds, no blockers left, the remaining findings are implementation detail that each section's Sol review will check against real code. The R8 fixes are not re-reviewed.

| # | Finding | Fix |
|---|---|---|
| 1 M | Revocation during upload publication | upload marked ready only after a synchronous re-check under the per-id lock; rollback otherwise (s4) |
| 2 M | URL classifier used on literal paths | `fileMediaMimeType` / `mediaItemFromFilePath` for filesystem paths; URL parsing only for authored destinations (s1, s4b, 00-design) |
| 3 M | Removing an in-flight draft strands the upload | pending id recorded at reservation; discard in every state, also when the id arrives late (s4, s4b) |
| 4 M | Viewer has no local-source branch for drafts | `local` items pass their picker URI, leased until the viewer closes (s9) |
| 5 M | Link-only SVG shows a blank page | bounded raster of the sanitised SVG for the pager (s9) |
| 6 m | Table-image limitation is wrong | table images go through `onImagePress`; test added (s8) |
