# Section 4: image attachments in prompts

t3code sources: `apps/server/src/assets/AttachmentUpload.ts:69-355` (upload URL, `storeAttachmentUpload` with exact byte count, `.part` then `link`), `attachmentStore.ts:70-72, 231-322` (ids, claim, sweep), `http.ts:857-913` (upload route), `orchestration-v2/AttachmentClaims.ts:62-168`, `Adapters/ClaudeAdapter.ts:3842-3888` (base64 image blocks), `CodexAdapter.ts:4606-4631` (`{ type: "image", url: "data:…" }`).

### Task 4.1: upload URL and upload route

**Files:**
- Create: `packages/backend/src/services/media/attachments.ts` (+ test).
- Modify: `handlers/session.ts` (`MSG.ATTACHMENT_UPLOAD_CREATE`), `ws/mobile-policy.ts` (scoped type), `api/routes/media-routes.ts` (`POST /api/media/upload/<token>`), `ws/auth.ts` (public like the GET route).

**Produces:**
```ts
createAttachmentStore(deps: { signer; now(); storeFile(sessionId, rel): string }): {
  createUpload(sessionId: string, input: { name; mimeType; sizeBytes }): AttachmentUploadCreateResponse;  // id "pending-<uuid>", url "/api/media/upload/<token>", ttl MEDIA_LIMITS.uploadTtlMs
  receive(token: string, body: ReadableStream<Uint8Array>, contentLength: number | null): Promise<204 | 400 | 404 | 409 | 413>;
  claim(sessionId: string, pendingIds: string[]): Promise<Array<SdkImageAttachment & { file: string }>>;  // moves pending → att/<newId>.<ext>
  sweep(): Promise<void>;   // pending older than MEDIA_LIMITS.pendingSweepMs, .part older than 1 h
}
```
Rules: `mimeType` must be sendable and `sizeBytes` ≤ `maxImageBytes`; `Content-Length` must equal `sizeBytes`; write to `pending/<id>.part`, enforce the exact byte count while streaming, sniff (`sniffImageMime`) and require it to match the claimed type family, then rename to `pending/<id>.<ext>`; a second upload to the same id → 409. `claim` refuses unknown ids, more than `maxAttachments`, and ids from another session; it fills `width`/`height` with `readImageSize`. Run `sweep` at most every 15 min from `createUpload`.

Tests: happy path upload then claim; wrong length → 400; 11 MiB → 413 at `createUpload`; bytes that are a GIF under `image/png` → 400; replay of a used token → 409; claim of another session's id → error; an expired upload token → 404; the sweep removes an old pending file.

- [ ] failing tests → implement → run → commit `feat(backend): signed image uploads for chat attachments`.

### Task 4.2: prompts carry images to the agent

**Files:**
- Modify: `sdk/types.ts` (`sendPrompt(text: string, images?: SdkPromptImage[])`, `interface SdkPromptImage { file: string; mimeType: string }`), `sdk-session-manager.ts` (`sendPrompt` claims `payload.attachments`, emits the `user_message` item with `attachments` metadata, passes images to the driver; queued prompts keep their images), `claude-driver.ts`, `codex-driver.ts`, `acp-driver.ts`, the shared session snapshot meta (`imageInput?: boolean`, true for Claude and Codex, for ACP agents only when the agent's `promptCapabilities.image` is true).
- Tests: manager test (claim + user item + driver call), one driver test each.

Driver formats: Claude — user message content `[{type:"text",text}, {type:"image", source:{type:"base64", media_type, data}}…]`; Codex — `input: [{type:"text",text}, {type:"image", url:"data:<mime>;base64,…"}…]` (confirm the field name against the Codex app-server schema Taskflow drives; if it takes `{type:"localImage", path}`, use that and pass the file path); ACP — `{type:"image", mimeType, data}` blocks when `imageInput`, else reject the prompt with "This agent can't take images".

Tests: a prompt with one attachment reaches the Claude fake with one image block and the `user_message` item has `attachments[0].mimeType`; a queued prompt (turn running) keeps its image; an ACP agent without the capability → error and no user item; a prompt with an already-claimed id → error; `text: ""` with one attachment is accepted (image-only prompt), `text: ""` with none is still rejected.

- [ ] failing tests → implement → run each test file alone → commit `feat(sessions): send image attachments to Claude, Codex and ACP agents`.
