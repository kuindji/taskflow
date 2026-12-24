# Section 2: the sync engine in session-ui

## Task 2.1: Merge rules

**Files:**
- Create: `packages/session-ui/src/store/draft-merge.ts`
- Test: `packages/session-ui/src/store/draft-merge.test.ts`

**Interfaces, produces:**

```ts
/** What this device knows of the backend's draft. */
export interface DraftSyncRecord {
    /** Null: no draft of this chat was seen yet. */
    draftId: string | null;
    revision: number;
    /** The last text of this device that the backend has. */
    confirmedText: string;
    /** Sent, and not answered yet. */
    pending: { saveId: string; text: string; base: ChatDraftBase | null } | null;
    /** Epoch ms of the last local edit that isn't confirmed. */
    editedAt: number | null;
}
export const NEW_DRAFT_RECORD: DraftSyncRecord; // null, 0, "", null, null

/**
 * Applies the backend's draft to this device's text. `event`: may be older than what is known here;
 * `answer`: from a list or a save's answer, so it is what the backend has.
 */
export function mergeRemoteDraft(
    text: string, record: DraftSyncRecord, remote: ChatDraft, deviceId: string,
    source: "event" | "answer",
): { text: string; record: DraftSyncRecord };

/** The text and the draft once this device's own send was taken; the app took the sent text out. */
export function settleSentDraft(
    text: string, remote: ChatDraft,
): { text: string; record: DraftSyncRecord };

/** Whether the backend lacks this device's text. */
export function isUnsaved(text: string, record: DraftSyncRecord): boolean;
```

`mergeRemoteDraft`, in this order:

```ts
const mine = remote.devices[deviceId];
if (record.pending && mine?.saveId === record.pending.saveId) {
    record = { ...record, draftId: remote.draftId, revision: mine.revision, confirmedText: record.pending.text, pending: null };
}
const next = { draftId: remote.draftId, revision: remote.revision, confirmedText: remote.text, pending: null };
// Closed since: what is here belongs to the chat before that.
if (record.draftId !== null && record.draftId !== remote.draftId) return adopt(remote.text);
if (remote.revision < record.revision && source === "answer") {
    // The backend lost a write. This device's text is the newer one.
    return keep(text);
}
if (remote.revision <= record.revision) return { text, record };
if (!isUnsaved(text, record)) return adopt(remote.text);
// The backend never had a text that is too long, so no other device can have sent or cleared it.
const confirmed = record.confirmedText.length > CHAT_DRAFT_MAX_LENGTH ? "" : record.confirmedText;
// Another device sent the first part of what both had.
if (remote.emptiedAt > record.revision && remote.text !== "" && text.startsWith(confirmed) && confirmed.endsWith(remote.text)) {
    return keep(remote.text + text.slice(confirmed.length));
}
const own =
    remote.emptiedAt > record.revision && confirmed !== "" && text.startsWith(confirmed)
        ? text.slice(confirmed.length).trimStart()
        : text;
return keep(join(own, remote.text));
```

Added after the review: if `text` ends with `\n\n${confirmed}` when the last line is reached, an earlier merge put that part there, so it goes before the join.

`adopt(t)` is `{ text: t, record: { ...next, editedAt: null } }`. `keep(t)` is `{ text: t, record: { ...next, editedAt: record.editedAt } }`, but when `t` is over the limit and `remote.tooLong`, its `confirmedText` is `t`: the backend knows already that the text is too long. Otherwise two devices that both hold a long text would answer each other's saves forever. `join(own, other)`: the other if one is empty; the longer one if either starts with the other; else `` `${own}\n\n${other}` ``. `isUnsaved`: `text !== record.confirmedText`, and always true when `text.length > CHAT_DRAFT_MAX_LENGTH`, so a long text is never replaced. `settleSentDraft` uses `join(text, remote.text)` and a record based on `remote`.

- [ ] **Step 1: Write failing tests.** Build remotes with a small helper; assert text and record. One test per line:
  - nothing unsaved: the remote text and an emptied remote are adopted
  - Review Focus 1: confirmed "Fix login" at 3, pending save "Fix login and logout", remote revision 5 with text "", `emptiedAt: 5` and this device's save at 4: text ""
  - confirmed "Fix login" at 3, local "Fix login and logout", remote emptied at 4: "and logout"
  - confirmed "Fix login", local "Fix the login", remote emptied: the whole local text
  - remote "Fix login now", local "Fix login": the longer one, no unsaved change left
  - remote "abc", local "xyz", confirmed "": `"xyz\n\nabc"`
  - an own save coming back while the local text is shorter by now: the local text stays, and `confirmedText` is the saved one
  - an event with an older or equal revision changes nothing
  - an answer with an older revision keeps the local text and takes over that revision
  - confirmed "Fix login and logout", local with " quickly" added, remote "and logout" after a send: "and logout quickly"
  - another `draftId`: the remote text, also over an unsaved local one
  - a stored draft without a record (`NEW_DRAFT_RECORD`) against an emptied remote: the local text stays
  - a local text of 100,001 characters is never replaced: not by another text, and not when it is confirmed (`tooLong`) and another device sent or cleared something since, with and without words added to it
  - `settleSentDraft("", remote with "and logout")` gives "and logout"; `settleSentDraft("hello again", emptied remote)` keeps "hello again" with `confirmedText: ""`
  - a local text of 100,001 characters and a `tooLong` remote of another device: the text stays, and `confirmedText` is that text
- [ ] **Step 2:** `bun test packages/session-ui/src/store/draft-merge.test.ts`. Expected: module not found.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The command passes.
- [ ] **Step 5:** Commit: `feat(session-ui): rules for one unsent text on two devices`

## Task 2.2: The engine

**Files:**
- Create: `packages/session-ui/src/store/draft-sync.ts`
- Modify: `packages/session-ui/src/store/sdk-session-store.ts`, `packages/session-ui/src/store/lost-answer.ts` (`useArrivedDraft`), `packages/session-ui/src/core.ts` and the package's main entry, `packages/session-ui/src/components/SdkSessionView.tsx` (send)
- Move: `draftTypedSince` from `packages/mobile/src/lib/composer-state.ts` into `sdk-session-store.ts` next to `draftAfterSent`, with its tests; mobile imports it from `@taskflow/session-ui/core`
- Test: `packages/session-ui/src/store/draft-sync.test.ts`, `sdk-session-store.test.ts`

**Interfaces, produces:**

```ts
// Store slices, both evicted with their chat in `evictSessions`
draftSyncBySession: Record<string, DraftSyncRecord>;
/** ISO time of the last edit of each unsent answer the backend lists. */
unsentSinceBySession: Record<string, string>;
// Store actions
/** The text from another device; not an edit. */
applyRemoteDraft(key: string, text: string, record: DraftSyncRecord): void;
setDraftSync(key: string, record: DraftSyncRecord): void;
setUnsentSince(key: string, since: string | null): void;
// SdkStoredDrafts gains
syncs?: Record<string, DraftSyncRecord>;

// draft-sync.ts
export interface DraftSync {
    /** The connection is ready: loads the drafts, settles lost answers, sends what is unsaved. */
    connected(backendId: string, transport: SdkTransport): Promise<void>;
    disconnected(backendId: string): void;
    /** `CHAT_DRAFT_CHANGED` from that backend. */
    changed(backendId: string, draft: ChatDraft): void;
    /** The owner left the chat. */
    left(sessionKey: string): void;
    stop(): void;
}
export function createDraftSync(deps: {
    deviceId: string;
    /** A message whose answer was lost or an error has arrived: its images go, as in `useArrivedDraft`. */
    onArrived(sessionKey: string, sent: SdkSubmittedDraft): void;
    now?: () => number;
    schedule?: (run: () => void, ms: number) => () => void;
}): DraftSync;

// sdk-session-store.ts: the engine registers this, and `sendPrompt` asks it. Null: a backend that
// is known to be older.
export function setDraftSourceProvider(
    provider: ((sessionKey: string) => ChatDraftSource | null) | null,
): void;
```

**Rules**

- **What is an edit:** `draftRevisionsBySession[key]` changed and is still there. `evictSessions` removes the entry and `restoreDrafts` doesn't touch it, so neither is an edit. `applyRemoteDraft` raises it too, so an open composer notices; the engine skips its own calls.
- An edit sets `editedAt` and starts a pause of 800 ms (restarted by each edit, at most 3 s after the first unsent one). One save per chat at a time; the next one starts from the answer.
- A save answers `saved` or `stale`: `mergeRemoteDraft`, then save again if still unsaved. If a `stale` answer leaves the base as it was, wait for the next edit or connection instead. `gone`: `applyRemoteDraft(key, "", NEW_DRAFT_RECORD)`. A `RequestRefusedError`: keep the text, try again at the next edit or connection. Anything else: `pending` stays, the next `connected` settles it, or a new list after 10 seconds if the connection is still there.
- `changed` merges when no save is open for that chat; otherwise it is kept and applied with the answer. It always updates `unsentSinceBySession` from `listed`.
- **Sending:** while `submittedBySession[key]?.answer === "open"`, no save starts and remote drafts wait. `sendPrompt` adds the provider's `draft` only when `submittedBySession[sessionKey]?.clientMessageId` equals its `clientMessageId`. Before the first list has answered it is included too: older backends ignore the field. When the submit is gone (taken), a zero-delay task applies the newest waiting draft with `settleSentDraft`: the phone takes the sent text out right after `endSubmit`. A draft counts only if its `devices[deviceId].messageId` is that message. If none is waiting, the engine asks for a list at once, and no save starts until that or the event has come. On `failed`, waiting drafts go through `mergeRemoteDraft` and saving goes on.
- **Did it arrive?** Before every merge, from an event, an answer or a list: if a submit that isn't open any more (`failed` or `unknown`) has the `clientMessageId` in `devices[deviceId].messageId`, the message arrived. Then call `onArrived`; take the sent text out; drop a `pending` save, which must not be repeated any more; call `endSubmit(…, "taken")`; and use `settleSentDraft` instead of `mergeRemoteDraft`. An uncertain steer ends as `failed` although the backend has queued it. Taking the text out is one function in `sdk-session-store.ts`, `textAfterArrival(draft: string, sent: SdkSubmittedDraft): string`: `draftAfterSent`, else `draftTypedSince(draft, sent.text)`, else the whole draft. `useArrivedDraft` uses it too: a chat's snapshot can come before the list.
- **Lost answer** (`unknown`): no save for that chat until a fresh `CHAT_DRAFT_LIST` answered; if still connected, ask for one at once. If the message didn't arrive by then, save the text. The `submitted` record stays, so `useArrivedDraft` and a later event can still settle it.
- **`connected`:** a refused list means an older backend: do nothing for it until the next connection. For each listed draft: the check above, then `mergeRemoteDraft`. If the record had a `pending` save that the draft's `devices[deviceId]` doesn't show, send that save again first, with the same id, base and text: it may still be on its way. The same for a `pending` first save (`base: null`) of a chat that isn't in the list. For each local chat of that backend that isn't in the list: if it is in `unreadable`, reset its record and save the text; with a `draftId` and nothing unsaved, drop the text; otherwise save it. Chats without a record and with a text get `left: true`, so old drafts are listed at once. `unsentSinceBySession` of that backend is replaced.
- **`left`:** with something unsaved, save at once with `left: true`; with a save open, send the leave after its answer; otherwise `CHAT_DRAFT_LEAVE`. A new edit cancels a leave that wasn't sent. Nothing for a chat without text.
- Over `CHAT_DRAFT_MAX_LENGTH`: one save with `text: ""` and `tooLong: true`, then none until the text is short enough or empty. `pending.text` and `confirmedText` are then the long text itself, so it isn't saved again for each letter; `isUnsaved` still protects it.
- **Desktop send:** in `SdkSessionView`, if the draft changed during the send, take the sent text off its beginning with `draftTypedSince` instead of leaving it whole.

- [ ] **Step 1: Write failing tests** against the real store, with a fake transport that records requests and answers by hand, and a fake scheduler. One test per line:
  - three edits within the pause make one save with the last text; an edit during a save makes a second one based on the new revision
  - `clearBackend`, `forgetSession` and `restoreDrafts` send nothing (Review Focus 4)
  - Review Focus 5: save "hello world" open, the text is cut to "hello", the event and the answer come: the text is "hello", and the next save sends it
  - an event of another device replaces an unedited text and updates `unsentSinceBySession`
  - a send within the pause: no save goes out, the prompt carries `draft`, and after the event and the answer the text is "" and nothing is saved
  - a send with a save open names its `saveId`
  - typing on during a send leaves only the new words, and they are saved
  - a plan reply or another prompt without `beginSubmit` carries no `draft`
  - lost answer, message arrived: after `connected` the text is empty and no save goes out, without the chat being subscribed
  - lost answer, not arrived: the text is saved, with its old `editedAgoMs`
  - Review Focus 1 through `connected`
  - an older backend refuses the list: no save ever, sending works as before and carries no `draft`
  - an uncertain steer: "hel" confirmed, "hello" sent, the event with the message id, then the error: the text is "", nothing is saved, `onArrived` got the images
  - the list answers before the message is taken, "hello" is saved, then the event and a `stale` answer come: the text is ""
  - typing on during a send whose answer is lost, message arrived: only the new words stay
  - the same with the chat's snapshot before the list, through `useArrivedDraft`
  - the answer to a send comes without an event: a list is asked for, and no save goes out before it answered
  - a message that arrived drops the `pending` save from before it
  - a `stale` answer that changes nothing isn't followed by a save
  - a `stale` answer with an older revision leads to one more save, not to a loop
  - a save lost with the connection is repeated with its id before the shorter text is saved
  - a chat in `unreadable` keeps its confirmed text and saves it
  - `gone` empties the text; a connection error keeps it and saves after the reconnect
  - `left` in each of its four cases
  - two devices that both hold a text over the limit: an event of the other one's `tooLong` save is followed by no save
  - the length limit: one `tooLong` save while typing on, and a save with the text again when it is shorter
- [ ] **Step 2:** `bun test packages/session-ui/src/store/draft-sync.test.ts`. Expected: fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bun test packages/session-ui packages/mobile/src/lib`, `bun run typecheck` and `bunx oxlint packages/session-ui packages/mobile` are clean.
- [ ] **Step 5:** Commit: `feat(session-ui): unsent texts are saved to the backend while typing`
