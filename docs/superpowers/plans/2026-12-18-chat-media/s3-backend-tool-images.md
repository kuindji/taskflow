# Section 3: tool-output, viewed and generated images

t3code sources: `packages/shared/src/toolOutput.ts:399-469` (`readToolOutputImage`, `toolOutputImages`, the two accepted block shapes), `apps/server/src/orchestration-v2/toolOutputImageBytes.ts:115-131` (store only served blocks; none when the item has a viewed image path), `Adapters/CodexAdapter.ts:623-638` (`inputImage`), `:6885-6922` (`imageGeneration` `savedPath`, `imageView`), `:8018-8054` (`projectGeneratedImages`), `Adapters/ClaudeAdapter.ts:8621, 8692` (Read on an image).

Viewed images need **no backend change**: Codex `imageView` and Claude `Read` already emit `file_read` items with the path; clients show a thumbnail when the item is completed and `mediaKindFromPath(path) === "image"` (Sections 5 and 8).

### Task 3.1: media sink for drivers

**Files:**
- Create: `packages/backend/src/services/media/tool-images.ts` (+ test).
- Modify: `packages/backend/src/services/sdk/types.ts` (`SdkDriverStartContext.media: SdkMediaSink`), `sdk-session-manager.ts` (build the sink per session from `mediaStoreDir`), Section 2's `MediaAccessDeps.toolOutputImage` implementation.

**Produces:**
```ts
interface SdkMediaSink {
  /** Decodes, sniffs and stores one tool-output image; null when over limits or not a sendable image. */
  saveToolImage(itemId: string, index: number, base64: string, claimedMime: string | undefined): Promise<SdkOutputImage | null>;
}
extractToolOutputImageBlocks(content: unknown): Array<{ base64: string; mimeType?: string }>  // t3 shapes: {type:"image", mimeType, data} and {type:"image", source:{type:"base64", media_type, data}}; first MEDIA_LIMITS.maxOutputImages
```
Files: `<store>/tool/<encodeURIComponent(itemId)>-<index>.<png|jpg|gif|webp>`; the type comes from `sniffImageMime`, never the claim; over `maxImageBytes` → skipped. `toolOutputImage(sessionId, itemId, index)` finds that file.

Tests: both block shapes are found; a 9th image is ignored; an SVG or HTML "image" block is ignored; a base64 body over 10 MiB is skipped; claimed `image/png` with JPEG bytes stores `.jpg`; the stored file resolves through `toolOutputImage`.

- [ ] failing tests → implement → run → commit `feat(backend): store tool-output images per session`.

### Task 3.2: drivers emit `outputImages`

**Files:**
- Modify: `claude-driver.ts` (`handleUserToolResults`: for `tool_call` items, save each image block, set `outputImages`; skip when the item is a `file_read` of an image path — t3's "viewed image wins" rule), `acp-driver.ts` / `acp-protocol.ts` (tool-call content `image` blocks → `outputImages` instead of the `[ACP image …]` text; keep the text form for images inside agent messages), `codex-driver.ts` (`mcpToolCall` result content images and `dynamicToolCall` `inputImage` data URLs → `outputImages`).
- Tests: extend each driver's existing tests in `packages/backend/src/services/sdk/__tests__/` (one new case per driver).

Rule for all drivers: the item update with `outputImages` is emitted only after the images are stored (await the sink before `emitEvent`); a failed save logs and leaves that image out.

Tests: Claude MCP tool result with one PNG block → the completed `tool_call` has `outputImages: [{ index: 0, mimeType: "image/png", sizeBytes }]` and the file exists; Claude Read of `/x/a.png` with an image block → `file_read`, no `outputImages`, nothing stored; ACP tool call with an image block → `outputImages`; Codex MCP result with an image → `outputImages`.

- [ ] failing tests → implement → run the driver tests one file at a time → commit `feat(backend): tool-output images in Claude, ACP and Codex sessions`.

### Task 3.3: Codex generated images

**Files:**
- Modify: `codex-driver.ts` (handle `imageGeneration` items: on completion remember `savedPath`; when the turn's final assistant message completes, rewrite its text with `appendGeneratedImageEmbeds(text, savedPaths)` from Section 1; keep the item out of the feed, or map it to a `tool_call` named `image_generation` if Codex sends no final message — copy t3's `projectGeneratedImages` choice).
- Test: `codex-driver` test with an `imageGeneration` item then an agent message → the final `assistant_message` text ends with an embed that classifies back to the saved path.

First confirm the app-server item shape (`imageGeneration`, `savedPath`) against t3 `CodexAdapter.ts:6885-6891` and the Codex version Taskflow drives; if Taskflow's Codex never sends it, record that in the handoff and skip this task.

- [ ] failing test → implement → run → commit `feat(backend): Codex generated images appear in the reply`.
