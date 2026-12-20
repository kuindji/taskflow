# Section 4 review round 2 — Sol 6.2 high

**Changes required** at `b9e84322`.

The prior findings are resolved. Real Chrome preserves the original page on refused navigation and measures all nine widths in 2.56 seconds. The PNG size boundary passes. Recorded prompting-mode runs for Claude, Codex and Antigravity each show signed PNG GET 200, nine render heights and no approvals.

## Remaining finding: duplicate reservation for inline previews

Claude and Codex can lose a successful preview thumbnail near the media quota. The service commits the PNG to pending storage, then each inline driver's sink reserves space for a second copy. If only one copy fits, the tool succeeds but the transcript has no thumbnail.

Locations: `html-render-service.ts` staging, `media/tool-images.ts` inline save, `media/stored-bytes.ts` reservation. Reviewer reproduced with real Chrome: eight MiB remaining, successful 5,930,037-byte PNG, then inline save and lookup both null. The same PNG saves with the same starting quota when no staged copy is present.

Independent verification: 196 tests across 14 files, including five real-Chrome tests, root typecheck and whitespace checks pass. No repository edits or live agent calls.
