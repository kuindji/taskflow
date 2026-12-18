# Section 3: tool-output, viewed and generated images

t3code sources: `packages/shared/src/toolOutput.ts:399-469` (`readToolOutputImage`, `toolOutputImages`, the two accepted block shapes), `apps/server/src/orchestration-v2/toolOutputImageBytes.ts:115-131` (none stored when the item has a viewed image path), `Adapters/CodexAdapter.ts:623-638` (`inputImage`), `:6885-6922` (`imageGeneration` `savedPath`, `imageView`), `:8018-8054` (`projectGeneratedImages`, also after settlement), `Adapters/ClaudeAdapter.ts:8621, 8692`.

Viewed images need **no backend change**: Codex `imageView` and Claude `Read` already emit `file_read` items with the path; clients show a thumbnail when the item is completed and `mediaKindFromPath(path) === "image"` (Sections 5 and 8).

### Task 3.1: synchronous media sink

**Files:**
- Create: `services/media/tool-images.ts` (+ test).
- Modify: `sdk/types.ts` (`SdkDriverStartContext.media: SdkMediaSink`), `session-lifecycle.ts` (inject a sink factory; pass the per-session sink in the context of **both** `driver.start` paths, launch `:1532` and resume `:2739`), Section 2's `toolOutputImage` dep.
- Test: one tool image through the normal launch path (session-lifecycle with the fake driver), so a missing wiring fails.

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
- ACP: images arrive both in `tool_call_update` content and as streamed content chunks (`acp-protocol.ts:1741-1771`); both forms feed the same list, de-duplicated by the SHA-256 of the bytes so a cumulative update can't re-add an image already seen in a chunk (and can't use up the 8 slots). `areSdkTurnItemsEqual` (`acp-driver.ts:667`) compares `outputImages`, and the streamed-content paths (`:3308`, the text fast path `:3394`) emit an upsert whenever the image list changes, also when status and text are unchanged. Images inside agent messages keep today's text form.
- Codex: `mcpToolCall` result content images and `dynamicToolCall` `inputImage` data URLs.

Tests: Claude MCP result with one PNG → completed `tool_call` with `outputImages: [{ index: 0, mimeType: "image/png", sizeBytes }]` and the file exists; Claude Read of `/x/a.png` with an image block → no `outputImages`, nothing stored; ACP update with an image followed by a second update with another image → indices 0 and 1, the first file untouched; an ACP streamed image chunk is captured; an image-only ACP chunk with unchanged status emits an upsert; a mixed text+image chunk publishes both; a cumulative update repeating a chunk's image keeps one entry; the replayed item keeps `outputImages`; Codex MCP result with an image → `outputImages`; a tool completion immediately followed by turn completion → the tool upsert with images precedes the turn-completed event; replay of the `.sdk.jsonl` keeps `outputImages`.

- [ ] failing tests → implement → run each driver test file alone → commit `feat(backend): tool-output images in Claude, ACP and Codex sessions`.

### Task 3.3: Codex generated images

**Files:** Modify `codex-driver.ts` (+ test with a scripted app-server peer).

Build against a provider fixture recorded from (or written to) the app-server schema of a Codex version that emits `imageGeneration` items with `savedPath` (compare t3 `CodexAdapter.ts:6885-6891`). Separately record in the handoff whether the Codex installed on this machine emits them (a compatibility note, not a reason to skip).

Behaviour: track saved paths per turn (≤ 8, de-duplicated), and keep that bounded state for the last 16 turns **after settlement** (the turn's item cache is evicted at `codex-driver.ts:1740`, so this state lives beside it). When the turn's final assistant item completes, or when an image completes after it, re-emit **that same item** with `generatedImages: [{ path }]` (the text is untouched). If the turn settles with images and no answer, emit one assistant item with stable id `<turnId>:generated-images`, empty text and the images. A failed generation adds nothing. `generatedImages` is never truncated by the SDK field cap or the history budget (`sdk-session-manager.ts:46, 190, 818`).

Tests: image before answer; image after answer (same item updated); `turn/completed` then a successful `imageGeneration` with no assistant text → the standalone item appears; a late image after a settled turn with an answer updates that answer; the same path twice → one entry; failed generation; images with no final text → the standalone item; an answer longer than the field cap still carries `generatedImages` live and in a history page; replay keeps them.

- [ ] failing tests → implement → run → commit `feat(backend): Codex generated images on the reply`.
