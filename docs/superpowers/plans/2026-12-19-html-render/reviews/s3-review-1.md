# Section 3 review — round 1

Reviewer: Sol 6.2 (`gpt-6.2-sol`, reasoningEffort high), T3 delegate. Read-only Level 1 review from `8519d1dde9ff68c01a96f4019cba9e5ac63f639d` through `1bfb24de954ab0e6ae06e8fc9f970a1860e7b630`.

**Verdict: Changes required.** Two transcript regressions reproduced with in-process driver fixtures.

1. **ACP can drop an attached HTML render after a content chunk.** A completed `html_render` attaches its reference. A subsequent `tool_call_content_chunk` rebuilds the cached item without that reference. The text delta leaves the displayed page intact until a repeated completion arrives with a summary. By then the ledger entry has been consumed, so the next upsert replaces the transcript item and the page disappears. Carry the existing reference through the chunk rebuild. Locations at the reviewed head: `packages/backend/src/services/sdk/acp-driver.ts:1462` (tool item construction), `:3450` (chunk handling).
2. **Codex text-only tool calls evict retained image and render references.** The new 64-entry map stores every MCP and dynamic tool item, including ordinary text-only calls. Reviewer reproduced an image-bearing completion followed by 64 text-only completions and a repeated completion without the image payload. The last upsert lost `outputImages`. The base cached only image-bearing items, so that sequence preserved the image. Keep ordinary text-only calls from consuming the retention budget. Location: `packages/backend/src/services/sdk/codex-driver.ts:1351` (metadata retention).

The known Task 3.5 gates remain open. OpenCode needs a rule for rendering nested calls, Antigravity needs wrapper normalization for approval and attachment, and Kimi needs authentication before its handshake can be checked. The reported Claude and Codex live checks passed. No live sessions were started during this review. Seven targeted unit tests and `git diff --check` passed.
