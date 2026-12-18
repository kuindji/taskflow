# Section 3: tool-output, viewed and generated images

t3code sources: `packages/shared/src/toolOutput.ts:399-469` (`readToolOutputImage`, `toolOutputImages`, the two accepted block shapes), `apps/server/src/orchestration-v2/toolOutputImageBytes.ts:115-131` (none stored when the item has a viewed image path), `Adapters/CodexAdapter.ts:623-638` (`inputImage`), `:6885-6922` (`imageGeneration` `savedPath`, `imageView`), `:8018-8054` (`projectGeneratedImages`, also after settlement), `Adapters/ClaudeAdapter.ts:8621, 8692`.

Viewed images need **no backend change**: Codex `imageView` and Claude `Read` already emit `file_read` items with the path; clients show a thumbnail when the item is completed and `mediaKindFromPath(path) === "image"` (Sections 5 and 8).

### Task 3.1: synchronous media sink

**Files:**
- Create: `services/media/tool-images.ts` (+ test).
- Modify: `sdk/types.ts` (`SdkDriverStartContext.media: SdkMediaSink`), `sdk-session-manager.ts` (build the sink per session from the media store), Section 2's `toolOutputImage` dep.

**Produces:**
```ts
interface SdkMediaSink {
  /** Decodes, sniffs and writes synchronously; null when over limits, over the session budget, or not a sendable image. */
  saveToolImage(itemId: string, index: number, base64: string, claimedMime: string | undefined): SdkOutputImage | null;
}
extractToolOutputImageBlocks(content: unknown): Array<{ base64: string; mimeType?: string }>;  // t3 shapes; first MEDIA_LIMITS.maxOutputImages
```
**Synchronous on purpose** (`writeFileSync` to a `.part`, then `renameSync`): the Claude consume loop (`claude-driver.ts:3399-3406`) and JSON-RPC notifications (`jsonrpc-stdio.ts:991`) call handlers synchronously, and an async save would let a tool completion publish after its turn settles or after close. Bytes per item are capped at 32 MiB, so the block is short. Store file name: `<sha256(itemId)[0..16]>-<index>.<ext>`, type from `sniffImageMime`, never the claim.

Tests: both block shapes are found; a 9th image is ignored; an SVG or HTML "image" block is ignored; a body over 10 MiB is skipped; images past 32 MiB in one item are skipped; claimed `image/png` with JPEG bytes stores `.jpg`; over the session budget → null; the stored file resolves through `toolOutputImage`.

- [ ] failing tests → implement → run → commit `feat(backend): store tool-output images per session`.

### Task 3.2: drivers emit `outputImages`

**Files:** Modify `claude-driver.ts` (`handleUserToolResults`), `acp-driver.ts` / `acp-protocol.ts`, `codex-driver.ts`; tests beside each driver's existing tests.

Rules for every driver:
- Images attach to `tool_call` items only. A `file_read` of an image path stores nothing (t3's "viewed image wins").
- An item's image `index` is its position in that tool call's accumulated list; a later update **merges** (existing indices keep their files; new images append) and every re-emitted upsert of that item carries `outputImages` forward (later upserts replace the whole item, `sdk-session-manager.ts:1518-1528`).
- ACP: images arrive both in `tool_call_update` content and as streamed content chunks (`acp-protocol.ts:1741-1771`); both forms feed the same list. Images inside agent messages keep today's text form.
- Codex: `mcpToolCall` result content images and `dynamicToolCall` `inputImage` data URLs.

Tests: Claude MCP result with one PNG → completed `tool_call` with `outputImages: [{ index: 0, mimeType: "image/png", sizeBytes }]` and the file exists; Claude Read of `/x/a.png` with an image block → no `outputImages`, nothing stored; ACP update with an image followed by a second update with another image → indices 0 and 1, the first file untouched; an ACP streamed image chunk is captured; Codex MCP result with an image → `outputImages`; a tool completion immediately followed by turn completion → the tool upsert with images precedes the turn-completed event; replay of the `.sdk.jsonl` keeps `outputImages`.

- [ ] failing tests → implement → run each driver test file alone → commit `feat(backend): tool-output images in Claude, ACP and Codex sessions`.

### Task 3.3: Codex generated images

**Files:** Modify `codex-driver.ts` (+ test).

First check the app-server schema of the Codex version Taskflow drives for `imageGeneration` items and `savedPath` (compare with t3 `CodexAdapter.ts:6885-6891`). If the installed Codex never emits them, record "unsupported by Codex <version>" in the handoff and skip the rest of this task.

Behaviour: track, per turn, the saved paths and the turn's canonical final assistant item. When the answer completes, or when an image completes after it, re-emit **that same item** with `appendGeneratedImageEmbeds(text, savedPaths)`. If the turn settles with images and no answer, emit one assistant item (stable id `<turnId>:generated-images`) holding only the embeds. A failed generation adds nothing.

Tests: image before answer; image after answer (same item updated); two images; failed generation; images with no final text → the standalone item; the final item replayed from `.sdk.jsonl` keeps the embeds.

- [ ] failing tests → implement → run → commit `feat(backend): Codex generated images appear in the reply`.
