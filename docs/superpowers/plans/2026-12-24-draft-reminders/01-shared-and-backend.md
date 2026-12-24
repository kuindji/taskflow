# Section 1: shared rules and backend

## Task 1.1: Types and the attention rule

**Files:**
- Create: `packages/shared/src/types/chat-draft.ts` (export from `packages/shared/src/index.ts`)
- Modify: `packages/shared/src/constants.ts` (`MSG`), `packages/shared/src/types/sdk.ts` (`SdkSessionPromptPayload`), `packages/shared/src/utils/attention.ts`
- Modify callers of `attentionOf` so they compile, passing `unsentSince: null`: `packages/ui/src/components/sidebar/attention-rows.ts`, `packages/mobile/src/lib/sidebar-model.ts`
- Test: `packages/shared/src/utils/attention.test.ts`

**Interfaces, produces:**

```ts
// MSG
CHAT_DRAFT_LIST: "chat-draft:list",
CHAT_DRAFT_SAVE: "chat-draft:save",
/** The owner left the chat with this text in it. */
CHAT_DRAFT_LEAVE: "chat-draft:leave",
CHAT_DRAFT_CHANGED: "chat-draft:changed",

// chat-draft.ts
export const CHAT_DRAFT_MAX_LENGTH = 100_000;

/** What the backend last took from one device. */
export interface ChatDraftDevice {
    saveId: string | null;
    /** The revision `saveId` made. */
    revision: number;
    /** `clientMessageId` of its last message that was accepted or queued. */
    messageId: string | null;
}

export interface ChatDraft {
    sessionId: string;
    /** New when a chat gets a draft again after it was closed. */
    draftId: string;
    revision: number;
    /** Empty after a send, after the owner cleared it, and when `tooLong`. */
    text: string;
    /** The text is only on the device that wrote it. */
    tooLong: boolean;
    /** The revision that last emptied the text by a send or by clearing; 0: never. */
    emptiedAt: number;
    /** ISO */
    editedAt: string;
    /** Device id of the last edit. */
    editedBy: string;
    /** Shown in Attention. */
    listed: boolean;
    devices: Record<string, ChatDraftDevice>;
}

export interface ChatDraftBase { draftId: string; revision: number }

export interface ChatDraftSavePayload {
    sessionId: string;
    deviceId: string;
    saveId: string;
    /** Null: this device knows no draft of the chat. */
    base: ChatDraftBase | null;
    text: string;
    tooLong?: true;
    /** How long ago the edit was made; the clocks of two devices differ. */
    editedAgoMs: number;
    left?: true;
}

/** `stale`: not based on the current draft. `gone`: the chat is closed, or was since `base`. */
export type ChatDraftSaveResponse =
    | { status: "saved" | "stale"; draft: ChatDraft }
    | { status: "gone" };

export interface ChatDraftLeavePayload { sessionId: string; deviceId: string; draftId: string }
export interface ChatDraftListResponse {
    drafts: ChatDraft[];
    /** Open chats whose stored draft couldn't be read: an app keeps its text and saves it again. */
    unreadable: string[];
}

/** The draft a prompt was sent from. */
export interface ChatDraftSource {
    deviceId: string;
    base: ChatDraftBase | null;
    /** A save that was still on its way. */
    saveId: string | null;
}

// SdkSessionPromptPayload
draft?: ChatDraftSource;

// attention.ts
export type AttentionReason = SdkPendingAttentionKind | "input" | "finished" | "unsent";
// AttentionFacts gains
/** ISO time of the last edit of a listed unsent answer; null without one. */
unsentSince: string | null;
```

`CHAT_DRAFT_CHANGED` carries a `ChatDraft`.

- [ ] **Step 1: Write failing tests** in `attention.test.ts`:

```ts
const base = { status: undefined, pendingCount: 0, pendingKind: null, pendingSince: null, outcome: undefined };
const live = { mode: "sdk", state: "live" } as const;
const at = "2026-12-24T10:00:00.000Z";

test("an unsent answer is listed for an idle and for a working chat", () => {
    for (const status of [undefined, "working"] as const) {
        expect(attentionOf(live, { ...base, status, unsentSince: at })).toEqual({ reason: "unsent", since: at });
    }
});
test("a request, then a finished turn, come before an unsent answer", () => {
    expect(attentionOf(live, { ...base, pendingCount: 1, unsentSince: at })?.reason).toBe("input");
    expect(attentionOf(live, { ...base, status: "attention", outcome: { id: "o", at }, unsentSince: at })?.reason).toBe("finished");
});
test("an interrupted chat is listed for an unsent answer only", () => {
    const interrupted = { mode: "sdk", state: "interrupted" } as const;
    expect(attentionOf(interrupted, { ...base, pendingCount: 1, unsentSince: null })).toBeNull();
    expect(attentionOf(interrupted, { ...base, pendingCount: 1, unsentSince: at })?.reason).toBe("unsent");
});
test("a CLI session never is", () => {
    expect(attentionOf({ mode: "cli", state: "live" }, { ...base, unsentSince: at })).toBeNull();
});
```

Also: `attentionReasonText("unsent")` is `"unsent answer"`; `sortByAttention` puts a newer `unsent` row after an older `finished` row, and that after an `approval` row.

- [ ] **Step 2:** `bun test packages/shared/src/utils/attention.test.ts`. Expected: the new tests fail.
- [ ] **Step 3:** Implement. Use the literal state values `SessionRef["state"]` already has.
- [ ] **Step 4:** The same command passes, and `bun run typecheck` is clean.
- [ ] **Step 5:** Commit: `feat(shared): unsent answers as a reason for attention`

## Task 1.2: The draft service

**Files:**
- Create: `packages/backend/src/services/chat-draft-service.ts`
- Test: `packages/backend/src/services/__tests__/chat-draft-service.test.ts`

**Interfaces**

- Consumes: Task 1.1's types, `writeJsonAtomic`, `KeyedQueue`.
- Produces:

```ts
interface ChatDraftServiceDeps {
    /** This instance's own folder. */
    dir: string;
    /** Must not wait for the session queue: closing a chat holds that queue and waits for `forget`. */
    chatState(sessionId: string): Promise<"open" | "closed" | "unknown">;
    /** Settles once every app that may see the chat was sent the event. */
    publish(draft: ChatDraft): Promise<void>;
    now?: () => number;
    schedule?: (run: () => void, ms: number) => () => void;
}
interface SentMessage {
    text: string;
    clientMessageId: string | null;
    source: ChatDraftSource | null;
}
interface ChatDraftService {
    init(): Promise<void>;
    list(): ChatDraftListResponse;
    save(payload: ChatDraftSavePayload): Promise<ChatDraftSaveResponse>;
    leave(payload: ChatDraftLeavePayload): Promise<void>;
    /** The owner's message was accepted, or kept in the queue. */
    messageTaken(sessionId: string, sent: SentMessage): Promise<void>;
    /** The chat is closed or about to be restored. */
    forget(sessionId: string): Promise<void>;
    /** Null: some project or task file can't be read; removes nothing. */
    sweep(known: ReadonlySet<string> | null): Promise<number>;
    /** Stops the timers and waits for the writes. */
    stop(): Promise<void>;
}
export function createChatDraftService(deps: ChatDraftServiceDeps): ChatDraftService;
```

**Rules the signature doesn't show**

- Memory is the source; a file is `<dir>/<sessionId>.json`, a `ChatDraft` without `listed`, plus `left: boolean`. Session ids that aren't `^[A-Za-z0-9_-]+$` are refused before they reach a path. A file that can't be parsed is renamed to `*.corrupt`, and its chat is in `unreadable` until `forget` or until anything creates its draft again, `messageTaken` included.
- Every step for one chat runs in a `KeyedQueue` under its session id. Publish after the write, and await it. If the write fails, the request fails and memory keeps the change. Lock order: session queue, then draft queue, never the other way round.
- `save`, in this order: `closed` gives `gone`; `unknown` throws, so the app keeps its text. For a chat in `unreadable`, any `base` counts as null. A `saveId` equal to `devices[deviceId].saveId` is a repeat: write again if the last write failed, answer `saved` with the current draft. A `base` whose `draftId` isn't the current one, or a `base` without a draft, gives `gone`. A null `base` with a draft, or any other revision, gives `stale`. Otherwise revision + 1, `devices[deviceId]` updated with its `messageId` kept, `editedAt = now - max(0, editedAgoMs)`, `left = payload.left ?? false`.
- `emptiedAt` becomes the new revision when a save's text is `""` without `tooLong`. With `tooLong` the stored text is `""` and `emptiedAt` stays.
- `listed = text.trim() !== "" && (left || now - editedAt >= 60_000)`. One timer per chat publishes when it turns true by time; `init` sets the timers again.
- `leave` counts only when `draftId` is current and `deviceId === editedBy`.
- `messageTaken` creates a draft (revision 1) if there is none and `source` is given, so the message id is kept. It records `messageId` for `source.deviceId`. Then:
  - `source.base` is the current draft and revision, or `source.saveId` is that device's last save and made the current revision: the text becomes `""`, whatever it was.
  - other `source`: if the text starts with the sent text, only the rest stays, `trimStart`ed; otherwise the text stays.
  - `source` null (an older app): emptied only if both texts are equal after `trim`.
  - With a `source` the revision always goes up and the draft is published, also when the text was already `""`: the app waits for that event, and an older save must not land any more. Without one, only when the text changes. `emptiedAt` becomes the new revision whenever the sent text was removed or the text is now empty.
- `devices` keeps the 20 most recently used entries.

- [ ] **Step 1: Write failing tests** with a temp folder, a fake clock and a fake scheduler. One test per line; assert the full response or `list()`:
  - a first save gives revision 1 and is not listed; after 59,999 ms still not; at 60,000 ms it is, and is published once
  - a save with `left`, and `leave` after a save, list at once; a next save unlists and starts a new minute
  - `leave` from a device that didn't make the last edit changes nothing
  - `editedAgoMs: 120_000` is listed at once, with `editedAt` two minutes ago
  - `"  \n"` is stored and never listed
  - a save on revision 1 when the current one is 2 gives `stale` with the current text, and the file is unchanged
  - the same `saveId` twice gives `saved` and the same revision
  - a save after `forget` with the old `base` gives `gone`; with `base: null` it makes a new `draftId`
  - `closed` gives `gone` and creates no file; `unknown` rejects and creates none
  - `tooLong` empties the stored text, unlists, and leaves `emptiedAt`
  - a second service on the same folder after 30 s lists it 30 s later, and keeps `devices`
  - a corrupt file doesn't stop `init`, other drafts load, its chat is in `unreadable`, and a save with an old `base` makes a new draft
  - `sweep(null)` removes nothing; `sweep(new Set(["a"]))` keeps `a` and removes `b`
  - `messageTaken`: each of the rules above, among them: stored `"hel"`, sent `"hello"` from that revision gives `""`; device B saved `"Fix login and logout"` after A's base, A sent `"Fix login"` gives `"and logout"`; the same with a text that doesn't begin with it keeps the whole text; an unrelated older app's `"continue"` leaves `"hello"`; a send from an already empty draft raises the revision and is published, and a save on the old revision is then `stale`; after a corrupt file, a send and then a save on the new draft give `saved`
- [ ] **Step 2:** `bun test packages/backend/src/services/__tests__/chat-draft-service.test.ts`. Expected: module not found.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The command passes.
- [ ] **Step 5:** Commit: `feat(backend): a service that keeps one unsent text per chat`

## Task 1.3: Messages, sends and phones

**Files:**
- Create: `packages/backend/src/handlers/chat-draft.ts` (`registerChatDraftHandlers`)
- Modify: `packages/backend/src/handlers/session.ts` (`SDK_SESSION_PROMPT`), `packages/backend/src/services/sdk/sdk-session-manager.ts`, `packages/backend/src/ws/mobile-policy.ts`, `packages/backend/src/ws/terminal-broadcaster.ts` and `ws/server.ts` (audience), `packages/backend/src/index.ts`, `packages/backend/src/config.ts`
- Test: `packages/backend/src/handlers/__tests__/chat-draft.test.ts`, `packages/backend/src/handlers/__tests__/session-sdk.test.ts`, `packages/backend/src/ws/auth.mobile.test.ts`

**Interfaces**

- Consumes: `ChatDraftService`; `sessionLifecycle.isSessionMobileEligible`, `sdkSessionManager.isClosing`.
- Produces: `sessionLifecycle.chatDraftState(sessionId: string): Promise<"open" | "closed" | "unknown">`; `config.chatDraftsDir = join(dataDir, "chat-drafts", instanceId)`; `SdkSessionManager.hasQueuedMessage(sessionId: string, clientMessageId: string): boolean`; `SendCutOffError` exported; `audience?: "local" | "mobile"` for `broadcast`.

**Rules**

- The handlers check every field's type and `text.length <= CHAT_DRAFT_MAX_LENGTH`, and pass on.
- For `CHAT_DRAFT_SAVE` and `CHAT_DRAFT_LEAVE` the phone guard checks only the session id, as for `CLOSED_CHAT_RESTORE`; in `MOBILE_SDK_SESSION_WS_TYPES` a closed chat would be refused instead of answered with `gone`. The handler answers `gone` for a closed chat and refuses an open one that isn't `isSessionMobileEligible`, checked again right before the change. `CHAT_DRAFT_LIST` goes into `MOBILE_ALLOWED_READ_WS_TYPES`, and its handler leaves out chats for which `isSessionMobileEligible` is false when `ctx.principal === "mobile"`, in `drafts` and in `unreadable`. It settles who may see what first and calls `list()` last, with nothing awaited before it returns: apps take a list as the truth, so it must not be older than an event they already have.
- `publish` broadcasts to `audience: "local"`, and to `audience: "mobile"` only after `isSessionMobileEligible`. The live-only filter would hide interrupted chats, so `CHAT_DRAFT_CHANGED` goes into `MOBILE_ALLOWED_GLOBAL_BROADCASTS` with a comment that its sender has checked the chat. Events of one chat keep their order across that await.
- The prompt handler, not `sendPrompt`, calls `messageTaken`, so broadcasts and agents never do. It awaits it before it answers, so the event reaches the sender first. If `sendPrompt` throws a `SendCutOffError` (a stop puts that message into the queue afterwards), or `hasQueuedMessage` is true, it calls `messageTaken` too and rethrows. An error in `messageTaken` is logged and doesn't fail the send.
- `chatDraftState` never uses `sessionQueue`; the exported `findChat` does. Closing: `unknown`. A live, published SDK chat that isn't internal: `open`, without reading files, because saves are frequent. Otherwise it looks through tasks, projects and Master with an `unreadable` set: an SDK ref of this instance that isn't internal is `open`; not found is `unknown` if anything was unreadable, else `closed`.
- Writes count as work for `dataDirGate`. `init()` runs before the server listens; `stop()` runs on shutdown, after the sessions stopped.

- [ ] **Step 1: Write failing tests**
  - save from a desktop client: a phone and a second desktop client both get `CHAT_DRAFT_CHANGED`
  - a chat a phone may not open: no event, not in its list, and its save is refused
  - an interrupted chat: the phone gets the event and lists it
  - a prompt with `draft` empties it, and the event is sent before the answer
  - a prompt without `draft` and with another text leaves it; so does an `SDK_BROADCAST` with exactly the draft's text
  - a steer that ends "uncertain" in the queue empties the draft and still answers with the error
  - a refused prompt leaves the draft
  - a stop during a send: after the restart the message is in the queue, and the draft is empty
  - a draft that changes while a phone's list checks its chats is in that list with its new text
  - a phone's save for a closed chat gets `gone`; for an open chat it may not use, an error
  - an unparsable task file: a save for its interrupted chat is refused, not `gone`
- [ ] **Step 2:** `bun test packages/backend/src/handlers/__tests__/chat-draft.test.ts packages/backend/src/handlers/__tests__/session-sdk.test.ts packages/backend/src/ws/auth.mobile.test.ts`. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The command passes.
- [ ] **Step 5:** Commit: `feat(backend): apps save and load unsent texts, and a send empties them`

## Task 1.4: Closing, restoring, clean-up, moving the data folder

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts` (`retireQueued`, `restoreClosedChat`; new optional dep `chatDrafts?: Pick<ChatDraftService, "forget">`), `packages/backend/src/services/task-store.ts`, `packages/backend/src/services/data-dir-migrator.ts` (`DATA_ITEMS`: `"chat-drafts"`), `packages/backend/src/index.ts`
- Test: the existing test files of these three modules

**Interfaces, produces:** `TaskStore.knownSessionIds(): Promise<Set<string> | null>`: every session in projects, active and archived tasks and Master; null when any of their files can't be read. Reuse what `sweepOrphanSessionLogs` reads instead of a second copy of it.

- `retireQueued` calls `forget` on every way out where the chat isn't open any more, the `!located` one included; not when it keeps the chat open. `withDrainedOwnersForRemoval` calls it for all chats of the removed owners when `chats` is `"delete"`, interrupted ones included. `restoreClosedChat` calls it before the chat is listed again.
- `index.ts` runs `sweep(await store.knownSessionIds())` after `init()`, behind a catch that logs.

- [ ] **Step 1: Write failing tests:** closing a chat forgets its draft, also while a save for it is waiting (it must not hang); a chat stopped by a shutdown keeps it; a restored chat starts without one; deleting a task or project forgets the drafts of its live and interrupted chats; `knownSessionIds` is null with an unparsable `projects.json` and with one unparsable task file; the migrator copies `chat-drafts`.
- [ ] **Step 2:** Run those files. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** They pass; then `bun run typecheck` and `bunx oxlint packages/shared packages/backend` are clean.
- [ ] **Step 5:** Commit: `feat(backend): unsent texts go with their chat`
