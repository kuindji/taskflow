# Section 4: image attachments in prompts

t3code sources: `apps/server/src/assets/AttachmentUpload.ts:69-355` (upload URL, exact byte count, `.part` then no-overwrite `link`), `attachmentStore.ts:70-72, 231-322` (ids, claim by copy, sweep), `http.ts:857-913`, `orchestration-v2/AttachmentClaims.ts:62-168`, `Adapters/ClaudeAdapter.ts:3842-3888`, `CodexAdapter.ts:4606-4631`.

### Task 4.1: upload reservation and the upload route

**Files:**
- Create: `services/media/attachments.ts` (+ test).
- Modify: `handlers/session.ts` (`MSG.ATTACHMENT_UPLOAD_CREATE`), `ws/mobile-policy.ts` (scoped type), `api/routes/media-routes.ts` (`POST /api/media/upload/<token>`; the `media` verdict from Section 2 already covers it).

**Produces:**
```ts
createAttachmentStore(deps: { signer; store: MediaStore; now();
  canPrompt(sessionId: string): Promise<boolean>;    // live, not read-only, accepts images (imageInput)
}): {
  createUpload(principal, sessionId: string, input: { name; mimeType; sizeBytes }): Promise<AttachmentUploadCreateResponse>;
  receive(token: string, body: ReadableStream<Uint8Array>, contentLength: number | null): Promise<204 | 400 | 404 | 409 | 413 | 507>;
  claim(sessionId: string, pendingIds: string[]): Promise<ClaimedAttachment[]>;
  lookup(sessionId: string, attachmentId: string): Promise<{ name: string; displayName: string; mimeType: string } | null>;
  sweep(): Promise<void>;
}
type ClaimedAttachment = SdkImageAttachment & { file: string };
```
Rules:
- `createUpload`: session must pass `canPrompt` (mobile principals also pass the scoped guard); sendable type; `sizeBytes` a safe integer from 1 to `maxAttachmentBytes` (3.75 MiB), validated before anything is reserved or signed; reserves a pending slot and the bytes **synchronously** in the store ledger (≤ 20 pending files and ≤ 100 MiB per session, plus the session and instance budgets) and 1 GiB free disk; the reservation is released when the upload expires, aborts or fails. Id `pending-<uuid>`. Upload claims bind `sid` and, for mobile, `msid` (rechecked in `receive`).
- `receive`: refused once the session is fenced (Section 2) or closing; after the body is read, it closes the part and releases its writer lease **before** queueing publication (see `00-design.md` → Redemption order); `Content-Length` must equal `sizeBytes`; open `pending/<id>.part` with `wx` (an existing file → 409, which also covers a concurrent second upload); enforce the exact byte count while streaming; sniff and require the claimed type; **re-check** per `00-design.md` → Redemption order; then, inside the session's mutation fence, publish with `link(part, pending/<id>.<ext>)` (no overwrite), write `pending/<id>.json` (display name, mime type, size, dimensions) **before** the link so a restart can recover it, unlink the part, commit the reservation (startup and the sweep delete a body without its metadata and metadata without its body); any failure unlinks the part and releases it.
- `claim`: validate the whole batch first (≤ 10, no duplicates, every id pending in this session); then, **under the session mutation queue** (closing/owner fences checked before touching disk; provider dispatch stays outside the queue), promote each **idempotently and serialized per pending id** (an in-process lock) with a stable destination id derived from the pending one (`pending-<uuid>` → `att-<uuid>`): (1) copy `pending/<id>.json` to `att/att-<uuid>.json` if missing; (2) rename `pending/pending-<uuid>.<ext>` → `att/att-<uuid>.<ext>` if the pending file still exists; (3) release the pending slot (bytes move to the session budget). A retry repeats the same steps and finds them done: a failure between any two steps leaves a state the next claim completes. No separate mapping file. A failed dispatch leaves only `att/` files, which die with the session.
- **One lock per pending id** (in-process) serializes publication, promotion and the sweep; each re-checks the files after taking it.
- `sweep` runs on a 15-min timer started with the backend (not only from uploads): pending older than 24 h, parts older than 1 h, expired reservations.

Tests: upload then claim; publication paused after the manifest write, sweep runs, publication finishes → the upload is still claimable; a session that stops while a finished upload waits to publish → part discarded, no deadlock; a batch totalling more than 20 MiB → refused before promotion; `sizeBytes` of 0, −1, 1.5, `NaN` and `Infinity` are refused and leave the ledger unchanged; upload → backend restart → send keeps the original display name; a close while a claim is paused between manifest and rename → no media directory is recreated; 20 concurrent `createUpload` calls near the per-session limit → exactly the allowed number succeed; a session archived while an upload streams → the part is discarded and the reservation released; closing the session while a finished upload waits for publication → close completes and the part is discarded; a failure injected after step 2 of promotion, then a retried prompt → the same attachment, dispatched once; wrong length → 400; 11 MiB → refused at `createUpload`; a GIF sent as `image/png` → 400; two concurrent uploads to one id → one 204, one 409; replay after publish → 409; a 21st pending upload → refused; claim with a duplicate id → error and nothing copied; claim of another session's id → error; claim twice (retry) → the same attachment id, one file on disk; two simultaneous claims of one id → the same attachment; after two successful ten-image sends a third upload still has slots; expired upload token → 404; revoked phone's upload → 404; `lookup` returns the display name; the sweep removes an old pending file.

- [ ] failing tests → implement → run → commit `feat(backend): signed image uploads for chat attachments`.

### Task 4.2: prompts carry images to the agent

**Files:**
- Modify: `packages/session-ui/src/store/sdk-session-store.ts` (`sendPrompt(text, attachments?)` forwards ids, `:1286`; `buildSnapshotMeta` `:177` projects `imageInput` into `SdkSessionMeta`), `packages/session-ui/src/types.ts` (`SdkSessionMeta.imageInput?`), `handlers/session.ts` (`SDK_SESSION_PROMPT` validates `attachments` as ≤ 10 strings and forwards them, `:259`), `handlers/system.ts` (`media.attachments: true`), `sdk/types.ts` (`sendPrompt(text: string, images?: SdkPromptImage[])`, `interface SdkPromptImage extends SdkImageAttachment { file: string }`), `sdk-session-manager.ts` (`sendPrompt` claims, then keeps its existing final live-session check before dispatch, `:2349-2365`, then passes images; **no user item of its own**), the driver snapshot builders (`imageInput` flows from the driver into the snapshot), `claude-driver.ts`, `codex-driver.ts`, `acp-driver.ts`, the shared snapshot meta (`imageInput`: Claude and Codex true; ACP agents per `promptCapabilities.image`).
- Tests: manager, store, handler, one per driver.

Each driver's **own** canonical user-item emission carries `attachments` (Claude `:1502` dispatch, ACP `:4844`, Codex `:1255`/`:1612` including a provider notification that arrives before the `turn/start` reply); queued prompts keep their images. Formats: Claude `[{type:"text"}?, {type:"image", source:{type:"base64", media_type, data}}…]`; Codex `input: [{type:"text"}?, {type:"localImage", path}…]` where the app-server schema supports it (no base64 in the JSON-RPC line, so the 64 MiB framing limit at `jsonrpc-stdio.ts:799` is never approached), else `{type:"image", url:"data:…"}` within the 20 MiB per-message cap; ACP `{type:"image", mimeType, data}`. The text block is omitted when the text is empty. ACP without `imageInput` → error "This agent can't take images".

Tests: one prompt with one attachment → exactly one `user_message` item, with `attachments[0].mimeType`, and the Claude fake received one image block; image-only prompt (`text: ""`) → no text block, accepted; `text: ""` with no attachments still rejected; queued prompt keeps its images and yields one user item; Codex notification-before-reply → one user item with attachments; ACP without capability → error and no user item; the store and handler forward `attachments`; `buildSnapshotMeta` carries `imageInput`; `SYSTEM_INFO.media.attachments` is true.

- [ ] failing tests → implement → run each file alone → commit `feat(sessions): send image attachments to Claude, Codex and ACP agents`.
