import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    CHAT_DRAFT_MAX_LENGTH,
    MSG,
    RequestRefusedError,
    type ChatDraft,
    type ChatDraftDevice,
    type ChatDraftListResponse,
    type ChatDraftSavePayload,
    type ChatDraftSaveResponse,
    type SdkSessionPromptPayload,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { NEW_DRAFT_RECORD, type DraftSyncRecord } from "./draft-merge";
import { createDraftSync, type DraftSync } from "./draft-sync";
import { textAfterArrival, useSdkSessionStore, type SdkSubmittedDraft } from "./sdk-session-store";

const ME = "phone";
const BACKEND = "m1";
const KEY = `${BACKEND}:s1`;
const LONG = "x".repeat(CHAT_DRAFT_MAX_LENGTH + 1);

interface OpenRequest {
    type: string;
    payload: unknown;
    resolve(value: unknown): void;
    reject(error: Error): void;
}

const store = () => useSdkSessionStore.getState();
const text = () => store().draftsBySession[KEY] ?? "";
const record = () => store().draftSyncBySession[KEY];
const type = (value: string) => store().setDraft(KEY, value);

function draftOf(value: string, revision: number, overrides: Partial<ChatDraft> = {}): ChatDraft {
    return {
        sessionId: "s1",
        draftId: "d1",
        revision,
        text: value,
        tooLong: false,
        emptiedAt: value === "" ? revision : 0,
        editedAt: "2026-12-24T10:00:00.000Z",
        editedBy: ME,
        listed: false,
        devices: {},
        ...overrides,
    };
}

function mine(device: Partial<ChatDraftDevice>): Pick<ChatDraft, "devices"> {
    return { devices: { [ME]: { saveId: null, revision: 0, messageId: null, ...device } } };
}

/** Lets every settled request run its course. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let time = 0;
let tasks: Array<{ at: number; run: () => void }> = [];
let open: OpenRequest[] = [];
let sent: OpenRequest[] = [];
let arrived: SdkSubmittedDraft[] = [];
let sync: DraftSync;

const transport: SdkTransport = {
    sendRequest<TRes>(requestType: string, payload: unknown): Promise<TRes> {
        return new Promise<TRes>((resolve, reject) => {
            const request: OpenRequest = {
                type: requestType,
                payload,
                resolve: (value) => resolve(value as TRes),
                reject,
            };
            open.push(request);
            sent.push(request);
        });
    },
    subscribeEvents: () => () => {},
};

/** Runs what is due within `ms`, in its order. */
async function pass(ms: number): Promise<void> {
    const end = time + ms;
    for (;;) {
        const next = tasks.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        tasks = tasks.filter((task) => task !== next);
        time = Math.max(time, next.at);
        next.run();
    }
    time = end;
    await settle();
}

function take(requestType: string): OpenRequest {
    const index = open.findIndex((request) => request.type === requestType);
    if (index === -1) throw new Error(`No open ${requestType}`);
    return open.splice(index, 1)[0];
}

async function answer(requestType: string, value: unknown): Promise<void> {
    const request = take(requestType);
    if (value instanceof Error) request.reject(value);
    else request.resolve(value);
    await settle();
}

const list = (drafts: ChatDraft[], unreadable: string[] = []): ChatDraftListResponse => ({
    drafts,
    unreadable,
});
const answerSave = (value: ChatDraftSaveResponse | Error) => answer(MSG.CHAT_DRAFT_SAVE, value);
const saves = () =>
    sent
        .filter((request) => request.type === MSG.CHAT_DRAFT_SAVE)
        .map((request) => request.payload as ChatDraftSavePayload);
const count = (requestType: string) =>
    sent.filter((request) => request.type === requestType).length;

function lastSave(): ChatDraftSavePayload {
    const save = saves().at(-1);
    if (!save) throw new Error("No save");
    return save;
}

/** The backend took the open save. */
async function acceptSave(revision: number): Promise<void> {
    const { saveId, text: value, tooLong } = lastSave();
    await answerSave({
        status: "saved",
        draft: draftOf(value, revision, {
            ...mine({ saveId, revision }),
            ...(tooLong && { tooLong, emptiedAt: 0 }),
        }),
    });
}

async function connect(drafts: ChatDraft[] = [], unreadable: string[] = []): Promise<void> {
    const connected = sync.connected(BACKEND, transport);
    await answer(MSG.CHAT_DRAFT_LIST, list(drafts, unreadable));
    await connected;
    await settle();
}

/** A chat whose text the backend has. */
async function connectWith(value: string, revision: number): Promise<void> {
    await connect([draftOf(value, revision)]);
    expect(text()).toBe(value);
}

/** Presses Send, as both apps do it. */
function send(value = text().trim()): { id: string; done: Promise<unknown> } {
    const id = store().beginSubmit(KEY, { text: value, imageIds: ["i1"], attachmentIds: [] });
    const done = store().sendPrompt(transport, "s1", value, [], {
        sessionKey: KEY,
        clientMessageId: id,
    });
    return { id, done: done.catch(() => {}) };
}

async function endSend(
    { id, done }: ReturnType<typeof send>,
    outcome: "taken" | "failed" | "unknown",
): Promise<void> {
    const errors = { failed: new RequestRefusedError("no"), unknown: new Error("closed") };
    const value = text();
    const submitted = store().submittedBySession[KEY];
    await answer(
        MSG.SDK_SESSION_PROMPT,
        outcome === "taken" ? { success: true, disposition: "started" } : errors[outcome],
    );
    await done;
    store().endSubmit(KEY, id, outcome);
    // The phone takes the sent text out after that.
    if (outcome === "taken") type(textAfterArrival(value, submitted));
}

const prompt = () => take(MSG.SDK_SESSION_PROMPT).payload as SdkSessionPromptPayload;
const promptPayload = () =>
    sent.filter((request) => request.type === MSG.SDK_SESSION_PROMPT).at(-1)
        ?.payload as SdkSessionPromptPayload;

beforeEach(() => {
    time = 1_000_000;
    tasks = [];
    open = [];
    sent = [];
    arrived = [];
    sync = createDraftSync({
        deviceId: ME,
        onArrived: (_key, submitted) => arrived.push(submitted),
        now: () => time,
        schedule(run, ms) {
            const task = { at: time + ms, run };
            tasks.push(task);
            return () => {
                tasks = tasks.filter((other) => other !== task);
            };
        },
    });
});

afterEach(() => {
    sync.stop();
    store().clearBackend(BACKEND);
    useSdkSessionStore.setState({
        draftsBySession: {},
        draftRevisionsBySession: {},
        submittedBySession: {},
        draftSyncBySession: {},
        unsentSinceBySession: {},
    });
});

describe("saving while typing", () => {
    test("three edits within the pause make one save with the last text", async () => {
        await connect();
        type("a");
        await pass(500);
        type("ab");
        await pass(500);
        type("abc");
        await pass(799);
        expect(saves()).toEqual([]);
        await pass(1);
        expect(saves()).toEqual([
            {
                sessionId: "s1",
                deviceId: ME,
                saveId: lastSave().saveId,
                base: null,
                text: "abc",
                editedAgoMs: 800,
            },
        ]);
        // The backend takes no other ids.
        expect(lastSave().saveId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    });

    test("typing without a pause is saved after three seconds", async () => {
        await connect();
        for (let i = 1; i <= 6; i += 1) {
            type("a".repeat(i));
            await pass(500);
        }
        expect(saves().map((save) => save.text)).toEqual(["a".repeat(6)]);
    });

    test("an edit during a save makes a second one on the new revision", async () => {
        await connect();
        type("a");
        await pass(800);
        type("ab");
        await pass(800);
        expect(saves()).toHaveLength(1);
        await acceptSave(1);
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ text: "ab", base: { draftId: "d1", revision: 1 } });
        await acceptSave(2);
        await pass(10_000);
        expect(saves()).toHaveLength(2);
        expect(record()).toEqual({
            draftId: "d1",
            revision: 2,
            confirmedText: "ab",
            pending: null,
            editedAt: null,
        });
    });

    test("a cleared text is saved as empty", async () => {
        await connectWith("hello", 1);
        type("");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "", base: { draftId: "d1", revision: 1 } });
    });

    test.each([
        ["clearBackend", () => store().clearBackend(BACKEND)],
        ["forgetSession", () => store().forgetSession(BACKEND, "s1")],
    ])("%s sends nothing, also not what was waiting", async (_, evict) => {
        await connectWith("hello", 1);
        type("hello you");
        evict();
        await pass(10_000);
        expect(saves()).toEqual([]);
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
    });

    test("restoreDrafts sends nothing", async () => {
        await connect();
        store().restoreDrafts({ drafts: { [KEY]: "old" }, queuedEdits: {}, submitted: {} });
        await pass(10_000);
        expect(saves()).toEqual([]);
    });

    test("a machine that goes with a send open makes no save, and the text stays stored", async () => {
        await connectWith("hello", 1);
        const { draftsBySession: drafts } = store();
        send();
        const { submittedBySession: submitted, draftSyncBySession: syncs } = store();
        store().clearBackend(BACKEND);
        sync.disconnected(BACKEND);
        store().restoreDrafts({ drafts, queuedEdits: {}, submitted, syncs });
        await pass(10_000);
        expect(saves()).toEqual([]);
        expect(text()).toBe("hello");
        expect(record()?.revision).toBe(1);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(1);
    });

    test("words deleted while their save comes back stay deleted", async () => {
        await connect();
        type("hello world");
        await pass(800);
        const { saveId } = lastSave();
        type("hello");
        const saved = draftOf("hello world", 1, mine({ saveId, revision: 1 }));
        sync.changed(BACKEND, saved);
        await answerSave({ status: "saved", draft: saved });
        expect(text()).toBe("hello");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "hello", base: { draftId: "d1", revision: 1 } });
    });

    test("another device's event replaces an unedited text, and it isn't saved back", async () => {
        await connectWith("hello", 1);
        const revision = store().draftRevisionsBySession[KEY] ?? 0;
        sync.changed(BACKEND, draftOf("hello you", 2, { editedBy: "mac", listed: true }));
        expect(text()).toBe("hello you");
        // An open composer notices.
        expect(store().draftRevisionsBySession[KEY]).toBeGreaterThan(revision);
        expect(store().unsentSinceBySession[KEY]).toBe("2026-12-24T10:00:00.000Z");
        sync.changed(BACKEND, draftOf("hello you", 3, { editedBy: "mac" }));
        expect(KEY in store().unsentSinceBySession).toBe(false);
        await pass(10_000);
        expect(saves()).toEqual([]);
    });

    test("another device's event that comes during a save is applied after its answer", async () => {
        await connectWith("abc", 1);
        type("abc def");
        await pass(800);
        const { saveId } = lastSave();
        sync.changed(BACKEND, draftOf("abc xyz", 2, { editedBy: "mac" }));
        expect(text()).toBe("abc def");
        await answerSave({ status: "stale", draft: draftOf("abc xyz", 2, { editedBy: "mac" }) });
        expect(text()).toBe("abc def\n\nabc xyz");
        expect(lastSave()).toMatchObject({
            text: "abc def\n\nabc xyz",
            base: { draftId: "d1", revision: 2 },
        });
        expect(lastSave().saveId).not.toBe(saveId);
    });

    test("a stale answer that changes nothing isn't followed by a save until the next edit", async () => {
        await connectWith("abc", 2);
        type("abcd");
        await pass(800);
        await answerSave({ status: "stale", draft: draftOf("abc", 2) });
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        type("abcde");
        await pass(800);
        expect(saves()).toHaveLength(2);
    });

    test("a stale answer with an older revision leads to one more save, not to a loop", async () => {
        await connectWith("abc", 5);
        type("abcd");
        await pass(800);
        await answerSave({ status: "stale", draft: draftOf("ab", 3) });
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ text: "abcd", base: { draftId: "d1", revision: 3 } });
        await answerSave({ status: "stale", draft: draftOf("ab", 3) });
        await pass(10_000);
        expect(saves()).toHaveLength(2);
        expect(text()).toBe("abcd");
    });

    test("gone empties the text", async () => {
        await connectWith("abc", 2);
        type("abcd");
        await pass(800);
        await answerSave({ status: "gone" });
        expect(text()).toBe("");
        expect(record()).toEqual(NEW_DRAFT_RECORD);
        await pass(10_000);
        expect(saves()).toHaveLength(1);
    });

    test("a refused save keeps the text and is tried again at the next edit", async () => {
        await connectWith("abc", 2);
        type("abcd");
        await pass(800);
        await answerSave(new RequestRefusedError("not now"));
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        expect(text()).toBe("abcd");
        type("abcde");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "abcde", base: { draftId: "d1", revision: 2 } });
    });

    test("a refused save whose event came is saved", async () => {
        await connectWith("abc", 2);
        type("abcd");
        await pass(800);
        const { saveId } = lastSave();
        sync.changed(BACKEND, draftOf("abcd", 3, mine({ saveId, revision: 3 })));
        await answerSave(new RequestRefusedError("disk full"));
        expect(record()).toMatchObject({ revision: 3, confirmedText: "abcd", pending: null });
    });
});

describe("after a lost connection", () => {
    test("a save is repeated with its id before the shorter text is saved", async () => {
        await connectWith("a", 1);
        type("a b c");
        await pass(800);
        const lost = lastSave();
        await answerSave(new Error("closed"));
        sync.disconnected(BACKEND);
        type("a b");
        await pass(5000);
        expect(saves()).toHaveLength(1);
        await connect([draftOf("a", 1)]);
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ saveId: lost.saveId, base: lost.base, text: "a b c" });
        await acceptSave(2);
        expect(saves()).toHaveLength(3);
        expect(lastSave()).toMatchObject({ text: "a b", base: { draftId: "d1", revision: 2 } });
    });

    test("a first save is repeated for a chat that isn't in the list", async () => {
        await connect();
        type("a");
        await pass(800);
        const { saveId } = lastSave();
        await answerSave(new Error("closed"));
        sync.disconnected(BACKEND);
        await connect();
        expect(lastSave()).toMatchObject({ saveId, base: null, text: "a" });
        expect(saves()).toHaveLength(2);
    });

    test("an answer from the connection before doesn't count", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        const late = take(MSG.CHAT_DRAFT_SAVE);
        sync.disconnected(BACKEND);
        late.resolve({ status: "gone" });
        await settle();
        expect(text()).toBe("ab");
    });

    test("what was typed offline is saved after the reconnect, with the time of the edit", async () => {
        await connectWith("a", 1);
        sync.disconnected(BACKEND);
        type("ab");
        await pass(90_000);
        await connect([draftOf("a", 1)]);
        expect(lastSave()).toMatchObject({ text: "ab", editedAgoMs: 90_000 });
    });

    test("a text sent from the other device after a lost answer isn't brought back", async () => {
        await connectWith("Fix login", 3);
        type("Fix login and logout");
        await pass(800);
        const { saveId } = lastSave();
        await answerSave(new Error("closed"));
        sync.disconnected(BACKEND);
        await connect([draftOf("", 5, mine({ saveId, revision: 4 }))]);
        expect(text()).toBe("");
        expect(KEY in store().unsentSinceBySession).toBe(false);
        await pass(10_000);
        expect(saves()).toHaveLength(1);
    });

    test("a chat whose stored draft can't be read keeps its text and saves it", async () => {
        await connectWith("abc", 4);
        sync.disconnected(BACKEND);
        await connect([], ["s1"]);
        expect(text()).toBe("abc");
        expect(lastSave()).toMatchObject({ text: "abc", base: null });
    });

    test("a confirmed text the backend has no draft of any more goes, an unsaved one is saved", async () => {
        await connect([draftOf("abc", 4), draftOf("def", 2, { sessionId: "s2", draftId: "d2" })]);
        sync.disconnected(BACKEND);
        store().setDraft(`${BACKEND}:s2`, "defg");
        await connect();
        expect(text()).toBe("");
        expect(record()).toEqual(NEW_DRAFT_RECORD);
        await pass(800);
        expect(saves()).toHaveLength(1);
        expect(lastSave()).toMatchObject({
            sessionId: "s2",
            text: "defg",
            base: { draftId: "d2", revision: 2 },
        });
    });

    test("a stored draft from before is saved as left", async () => {
        store().restoreDrafts({ drafts: { [KEY]: "old" }, queuedEdits: {}, submitted: {} });
        await connect();
        expect(saves()).toHaveLength(1);
        expect(lastSave()).toMatchObject({ text: "old", base: null, left: true });
    });

    test("what is typed before the first list isn't saved as left", async () => {
        const connected = sync.connected(BACKEND, transport);
        type("new");
        await pass(800);
        expect(saves()).toEqual([]);
        await answer(MSG.CHAT_DRAFT_LIST, list([]));
        await connected;
        expect(lastSave()).toMatchObject({ text: "new" });
        expect(lastSave().left).toBeUndefined();
    });

    test("the list replaces which chats are listed, of its backend only", async () => {
        store().setUnsentSince(`${BACKEND}:old`, "2026-12-01T00:00:00.000Z");
        store().setUnsentSince("other:s1", "2026-12-01T00:00:00.000Z");
        await connect([draftOf("abc", 1, { listed: true })]);
        expect(store().unsentSinceBySession).toEqual({
            [KEY]: "2026-12-24T10:00:00.000Z",
            "other:s1": "2026-12-01T00:00:00.000Z",
        });
    });

    test("a list that timed out is asked for again, although nobody types", async () => {
        const connected = sync.connected(BACKEND, transport);
        type("a");
        sync.left(KEY);
        await answer(MSG.CHAT_DRAFT_LIST, new Error("timed out"));
        await connected;
        await pass(9_999);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(1);
        await pass(1);
        await answer(MSG.CHAT_DRAFT_LIST, list([]));
        expect(lastSave()).toMatchObject({ text: "a", left: true });
        await acceptSave(1);
        await pass(60_000);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(2);
    });

    test("a save that timed out is repeated on the same connection", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        const { saveId } = lastSave();
        await answerSave(new Error("timed out"));
        await pass(10_000);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("a", 1)]));
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ saveId, text: "ab" });
    });

    test("a list whose answer decides about a send is asked for again", async () => {
        await connectWith("hello", 1);
        await endSend(send(), "unknown");
        await pass(0);
        await answer(MSG.CHAT_DRAFT_LIST, new Error("timed out"));
        type("hello you");
        await pass(10_000);
        expect(saves()).toEqual([]);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hello", 1)]));
        expect(lastSave()).toMatchObject({ text: "hello you" });
    });

    test("a list that times out twice is asked for a third time", async () => {
        const connected = sync.connected(BACKEND, transport);
        type("a");
        await answer(MSG.CHAT_DRAFT_LIST, new Error("timed out"));
        await connected;
        await pass(10_000);
        await answer(MSG.CHAT_DRAFT_LIST, new Error("timed out"));
        await pass(10_000);
        await answer(MSG.CHAT_DRAFT_LIST, list([]));
        expect(lastSave()).toMatchObject({ text: "a" });
    });

    test("a list that fails only after the connection is gone isn't asked for again", async () => {
        const connected = sync.connected(BACKEND, transport);
        sync.disconnected(BACKEND);
        await answer(MSG.CHAT_DRAFT_LIST, new Error("closed"));
        await connected;
        await pass(60_000);
        expect(sent).toHaveLength(1);
    });

    test("nothing is asked for again once the connection is gone", async () => {
        const connected = sync.connected(BACKEND, transport);
        await answer(MSG.CHAT_DRAFT_LIST, new Error("closed"));
        await connected;
        sync.disconnected(BACKEND);
        await pass(60_000);
        expect(sent).toHaveLength(1);
    });

    test("a refused save is tried again after a reconnect", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        await answerSave(new RequestRefusedError("not now"));
        sync.disconnected(BACKEND);
        await connect([draftOf("a", 1)]);
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ text: "ab" });
    });

    test("a save's answer that comes after the chat was dropped changes nothing", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        store().forgetSession(BACKEND, "s1");
        await acceptSave(2);
        expect(record()).toBeUndefined();
        expect(text()).toBe("");
    });

    test("a stored record doesn't replace what is known since", () => {
        const known: DraftSyncRecord = { ...NEW_DRAFT_RECORD, draftId: "d1", revision: 5 };
        store().setDraftSync(KEY, known);
        store().restoreDrafts({
            drafts: {},
            queuedEdits: {},
            submitted: {},
            syncs: { [KEY]: { ...known, revision: 2 } },
        });
        expect(record()).toEqual(known);
    });
});

describe("sending", () => {
    test("within the pause: no save goes out, and nothing is left", async () => {
        await connectWith("hel", 1);
        type("hello");
        const message = send();
        expect(promptPayload().draft).toEqual({
            deviceId: ME,
            base: { draftId: "d1", revision: 1 },
            saveId: null,
        });
        await pass(5000);
        expect(saves()).toEqual([]);
        sync.changed(BACKEND, draftOf("", 2, mine({ messageId: message.id })));
        // Not before the answer: iOS would put the sent text back.
        expect(text()).toBe("hello");
        await endSend(message, "taken");
        await pass(5000);
        expect(text()).toBe("");
        expect(record()).toMatchObject({ revision: 2, confirmedText: "" });
        expect(saves()).toEqual([]);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(1);
    });

    test("with a save open names that save", async () => {
        await connectWith("hel", 1);
        type("hello");
        await pass(800);
        send();
        expect(promptPayload().draft).toEqual({
            deviceId: ME,
            base: { draftId: "d1", revision: 1 },
            saveId: lastSave().saveId,
        });
    });

    test("a save's answer during the send doesn't change the text", async () => {
        await connectWith("hel", 1);
        type("hello");
        await pass(800);
        const message = send();
        const { saveId } = lastSave();
        await answerSave({ status: "stale", draft: draftOf("hel lo", 2, { editedBy: "mac" }) });
        expect(text()).toBe("hello");
        sync.changed(
            BACKEND,
            draftOf("hel lo", 3, { editedBy: "mac", ...mine({ saveId, messageId: message.id }) }),
        );
        await endSend(message, "taken");
        await pass(0);
        expect(text()).toBe("hel lo");
    });

    test("typing on during a send leaves only the new words, and they are saved", async () => {
        await connectWith("hello", 1);
        const message = send();
        type("hello again");
        await pass(5000);
        expect(saves()).toEqual([]);
        sync.changed(BACKEND, draftOf("", 2, mine({ messageId: message.id })));
        await endSend(message, "taken");
        await pass(800);
        expect(text()).toBe("again");
        expect(lastSave()).toMatchObject({ text: "again", base: { draftId: "d1", revision: 2 } });
    });

    test("a prompt that isn't the chat's draft carries none", async () => {
        await connectWith("hello", 1);
        void store().sendPrompt(transport, "s1", "Implement the plan", [], { sessionKey: KEY });
        expect(prompt().draft).toBeUndefined();
        void store().sendPrompt(transport, "s1", "Yes", [], {
            sessionKey: KEY,
            clientMessageId: "cm_other",
        });
        expect(prompt().draft).toBeUndefined();
    });

    test("a failed one keeps the text, and what another device added meanwhile is merged", async () => {
        await connectWith("hello", 1);
        const message = send();
        sync.changed(BACKEND, draftOf("hello you", 2, { editedBy: "mac" }));
        await endSend(message, "failed");
        await pass(0);
        expect(text()).toBe("hello you");
        type("hello you two");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "hello you two" });
    });

    test("without an event a list is asked for, and no save goes out before it answered", async () => {
        await connectWith("hello", 1);
        const message = send();
        type("hello again");
        await endSend(message, "taken");
        await pass(5000);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(2);
        expect(saves()).toEqual([]);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("", 2, mine({ messageId: message.id }))]));
        expect(text()).toBe("again");
        expect(lastSave()).toMatchObject({ text: "again", base: { draftId: "d1", revision: 2 } });
    });

    test("the event alone settles it too, and the list then changes nothing", async () => {
        await connectWith("hello", 1);
        const message = send();
        await endSend(message, "taken");
        await pass(0);
        const settled = draftOf("", 2, mine({ messageId: message.id }));
        sync.changed(BACKEND, settled);
        expect(record()).toMatchObject({ revision: 2, confirmedText: "" });
        await answer(MSG.CHAT_DRAFT_LIST, list([settled]));
        await pass(5000);
        expect(saves()).toEqual([]);
    });

    test("an event that doesn't show the message settles nothing", async () => {
        await connectWith("hello", 1);
        const message = send();
        await endSend(message, "taken");
        await pass(0);
        sync.changed(BACKEND, draftOf("hello you", 2, { editedBy: "mac" }));
        expect(text()).toBe("");
        await pass(5000);
        expect(saves()).toEqual([]);
        sync.changed(
            BACKEND,
            draftOf("you", 3, { emptiedAt: 3, ...mine({ messageId: message.id }) }),
        );
        expect(text()).toBe("you");
    });

    test("a taken message the backend couldn't note doesn't stop the saving", async () => {
        await connectWith("hello", 1);
        const message = send();
        await endSend(message, "taken");
        await pass(0);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hello", 1)]));
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "" });
        await acceptSave(2);
        type("next");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "next" });
    });

    test("of the drafts that come during a send the newest counts", async () => {
        await connectWith("hello", 1);
        const message = send();
        sync.changed(BACKEND, draftOf("hello you two", 3, { editedBy: "mac" }));
        sync.changed(BACKEND, draftOf("hello you", 2, { editedBy: "mac" }));
        await endSend(message, "failed");
        await pass(0);
        expect(text()).toBe("hello you two");
    });

    test("a new draft that comes during a send replaces one from before the closing", async () => {
        await connectWith("hello", 5);
        const message = send();
        sync.changed(BACKEND, draftOf("hello you", 6, { editedBy: "mac" }));
        sync.changed(BACKEND, draftOf("new", 1, { draftId: "d2", editedBy: "mac" }));
        await endSend(message, "failed");
        await pass(0);
        expect(text()).toBe("new");
    });

    test("another device's words stay when the message only took its own out", async () => {
        await connectWith("hello", 1);
        const message = send();
        sync.changed(
            BACKEND,
            draftOf("and more", 3, { emptiedAt: 3, ...mine({ messageId: message.id }) }),
        );
        await endSend(message, "taken");
        await pass(5000);
        expect(text()).toBe("and more");
        expect(saves()).toEqual([]);
    });

    test("a second message that fails before the first one is settled keeps its whole text", async () => {
        await connectWith("hello", 1);
        const first = send();
        await endSend(first, "taken");
        type("hello again");
        const second = send();
        await endSend(second, "failed");
        await pass(0);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("", 2, mine({ messageId: first.id }))]));
        await pass(800);
        expect(text()).toBe("hello again");
        expect(lastSave()).toMatchObject({ text: "hello again" });
    });
});

describe("an answer to a send that was lost", () => {
    const loseSend = async () => {
        const message = send();
        await endSend(message, "unknown");
        await pass(0);
        return message;
    };

    test("arrived: the text and images go once connected, without the chat being open", async () => {
        await connectWith("hello", 1);
        const message = await loseSend();
        await answer(MSG.CHAT_DRAFT_LIST, new Error("closed"));
        sync.disconnected(BACKEND);
        await connect([draftOf("", 2, mine({ messageId: message.id }))]);
        expect(text()).toBe("");
        expect(KEY in store().submittedBySession).toBe(false);
        expect(arrived.map(({ imageIds }) => imageIds)).toEqual([["i1"]]);
        await pass(10_000);
        expect(saves()).toEqual([]);
    });

    test("not arrived: the text is saved with the time of its edit", async () => {
        await connectWith("hel", 1);
        type("hello");
        await loseSend();
        await pass(5000);
        expect(saves()).toEqual([]);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hel", 1)]));
        expect(lastSave()).toMatchObject({ text: "hello", editedAgoMs: 5000 });
        expect(store().submittedBySession[KEY]?.answer).toBe("unknown");
        expect(arrived).toEqual([]);
    });

    test("arrived, while the other device sent its first words: nothing of it stays", async () => {
        await connectWith("A", 1);
        type("A B");
        const message = send();
        sync.changed(BACKEND, draftOf("", 2));
        await endSend(message, "unknown");
        await pass(0);
        // Until the list tells, the message's words stay together.
        expect(text()).toBe("A B");
        await answer(
            MSG.CHAT_DRAFT_LIST,
            list([draftOf("", 3, { emptiedAt: 3, ...mine({ messageId: message.id }) })]),
        );
        expect(text()).toBe("");
        expect(store().submittedBySession[KEY]).toBeUndefined();
        expect(count(MSG.CHAT_DRAFT_SAVE)).toBe(0);
    });

    test("not arrived, while the other device sent its first words: the rest is saved", async () => {
        await connectWith("A", 1);
        type("A B");
        const message = send();
        sync.changed(BACKEND, draftOf("", 2));
        await endSend(message, "unknown");
        await pass(0);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("", 2)]));
        expect(text()).toBe("B");
        expect(lastSave()).toMatchObject({ text: "B", base: { draftId: "d1", revision: 2 } });
    });

    test("a list asked for before the answer was lost doesn't tell", async () => {
        await connectWith("hel", 1);
        const reconnected = sync.connected(BACKEND, transport);
        type("hello");
        await loseSend();
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hel", 1)]));
        await reconnected;
        expect(saves()).toEqual([]);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hel", 1)]));
        expect(saves()).toHaveLength(1);
    });

    test("an uncertain steer that is queued leaves nothing", async () => {
        await connectWith("hel", 1);
        type("hello");
        const message = send();
        sync.changed(BACKEND, draftOf("", 2, mine({ messageId: message.id })));
        await endSend(message, "failed");
        await pass(10_000);
        expect(text()).toBe("");
        expect(saves()).toEqual([]);
        expect(arrived.map(({ imageIds }) => imageIds)).toEqual([["i1"]]);
        expect(KEY in store().submittedBySession).toBe(false);
    });

    test("taken only after the text was saved again: it still goes", async () => {
        await connectWith("hel", 3);
        type("hello");
        const message = await loseSend();
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("hel", 3)]));
        expect(lastSave()).toMatchObject({ text: "hello" });
        const emptied = draftOf("", 4, mine({ messageId: message.id }));
        sync.changed(BACKEND, emptied);
        await answerSave({ status: "stale", draft: emptied });
        expect(text()).toBe("");
        await pass(10_000);
        expect(saves()).toHaveLength(1);
    });

    test("typing on: only the new words stay", async () => {
        await connectWith("hello", 1);
        const message = await loseSend();
        type("hello again");
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("", 2, mine({ messageId: message.id }))]));
        expect(text()).toBe("again");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "again", base: { draftId: "d1", revision: 2 } });
    });

    test("typing on: the same when the chat itself shows the message before the list", async () => {
        await connectWith("hello", 1);
        const message = await loseSend();
        type("hello again");
        // What `useArrivedDraft` does.
        type(textAfterArrival(text(), store().submittedBySession[KEY]));
        store().endSubmit(KEY, message.id, "taken");
        await pass(5000);
        expect(saves()).toEqual([]);
        for (let i = 0; i < 2; i += 1) {
            await answer(
                MSG.CHAT_DRAFT_LIST,
                list([draftOf("", 2, mine({ messageId: message.id }))]),
            );
        }
        expect(text()).toBe("again");
        expect(lastSave()).toMatchObject({ text: "again", base: { draftId: "d1", revision: 2 } });
        expect(saves()).toHaveLength(1);
    });

    test("a message that arrived drops the save from before it", async () => {
        await connectWith("hel", 1);
        type("hello");
        await pass(800);
        const message = send();
        await answerSave(new Error("closed"));
        await endSend(message, "unknown");
        sync.disconnected(BACKEND);
        await pass(0);
        await connect([draftOf("", 2, mine({ messageId: message.id }))]);
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        expect(record()?.pending).toBeNull();
        expect(text()).toBe("");
    });
});

describe("an older backend", () => {
    test("gets no save, and a message without a draft", async () => {
        store().restoreDrafts({ drafts: { [KEY]: "old" }, queuedEdits: {}, submitted: {} });
        const connected = sync.connected(BACKEND, transport);
        await answer(MSG.CHAT_DRAFT_LIST, new RequestRefusedError("Unknown message type"));
        await connected;
        type("hello");
        await pass(10_000);
        sync.left(KEY);
        const message = send();
        expect(promptPayload().draft).toBeUndefined();
        await endSend(message, "taken");
        await pass(10_000);
        expect(text()).toBe("");
        expect(saves()).toEqual([]);
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
        expect(count(MSG.CHAT_DRAFT_LIST)).toBe(1);
    });

    test("a message sent before the first list answered carries the draft", async () => {
        void sync.connected(BACKEND, transport);
        type("hello");
        send();
        expect(promptPayload().draft).toEqual({ deviceId: ME, base: null, saveId: null });
    });
});

describe("leaving the chat", () => {
    test("while an older save is repeated tells it with the newer text", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(1000);
        type("abc");
        sync.disconnected(BACKEND);
        await answerSave(new Error("closed"));
        sync.left(KEY);
        await connect([draftOf("a", 1)]);
        expect(lastSave()).toMatchObject({ text: "ab" });
        expect(lastSave().left).toBeUndefined();
        await acceptSave(2);
        expect(lastSave()).toMatchObject({ text: "abc", left: true });
    });

    for (const isTakenOutFirst of [true, false]) {
        const order = isTakenOutFirst ? "before" : "after";
        test(`while a message is sent holds for what was typed on, taken out ${order} the end`, async () => {
            await connectWith("go", 1);
            const { id, done } = send();
            type("go on then");
            await pass(1000);
            sync.left(KEY);
            await answer(MSG.SDK_SESSION_PROMPT, { success: true, disposition: "started" });
            await done;
            if (isTakenOutFirst) type("on then");
            store().endSubmit(KEY, id, "taken");
            if (!isTakenOutFirst) type("on then");
            await settle();
            await pass(0);
            sync.changed(BACKEND, draftOf("", 2, mine({ messageId: id })));
            await pass(1000);
            expect(lastSave()).toMatchObject({ text: "on then", left: true });
        });
    }

    test.each(["taken", "failed"] as const)(
        "while a message is sent holds for a file that was added, send %s",
        async (outcome) => {
            await connectWith("go", 1);
            const { id, done } = send();
            store().addPathsToDraft(KEY, "/a.txt");
            sync.left(KEY);
            await answer(
                MSG.SDK_SESSION_PROMPT,
                outcome === "taken" ? { success: true } : new RequestRefusedError("no"),
            );
            await done;
            if (outcome === "taken") type("");
            store().endSubmit(KEY, id, outcome);
            await pass(0);
            if (outcome === "taken") {
                sync.changed(BACKEND, draftOf("", 2, mine({ messageId: id })));
            }
            await pass(1000);
            const expected = outcome === "taken" ? "/a.txt " : "go /a.txt ";
            expect(lastSave()).toMatchObject({ text: expected, left: true });
        },
    );

    test("while a message is sent is over once the owner types again", async () => {
        await connectWith("go", 1);
        const { id, done } = send();
        sync.left(KEY);
        type("go on");
        await answer(MSG.SDK_SESSION_PROMPT, { success: true, disposition: "started" });
        await done;
        type("on");
        store().endSubmit(KEY, id, "taken");
        await pass(0);
        sync.changed(BACKEND, draftOf("", 2, mine({ messageId: id })));
        await pass(1000);
        expect(lastSave()).toMatchObject({ text: "on" });
        expect(lastSave().left).toBeUndefined();
    });

    test("is over when the owner takes the words of a failed message out", async () => {
        await connectWith("go on", 1);
        await endSend(send("go"), "failed");
        await pass(0);
        sync.disconnected(BACKEND);
        sync.left(KEY);
        type("on");
        await connect([draftOf("go on", 1)]);
        await pass(1000);
        expect(lastSave()).toMatchObject({ text: "on" });
        expect(lastSave().left).toBeUndefined();
    });

    test("with something unsaved saves it at once as left", async () => {
        await connectWith("a", 1);
        type("ab");
        sync.left(KEY);
        await settle();
        expect(saves()).toHaveLength(1);
        expect(lastSave()).toMatchObject({ text: "ab", left: true });
        await acceptSave(2);
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
    });

    test("with a save open tells the backend after its answer", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        sync.left(KEY);
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
        await acceptSave(2);
        expect(take(MSG.CHAT_DRAFT_LEAVE).payload).toEqual({
            sessionId: "s1",
            deviceId: ME,
            draftId: "d1",
        });
    });

    test("with everything saved tells the backend", async () => {
        await connectWith("a", 1);
        sync.left(KEY);
        await settle();
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(1);
        expect(saves()).toEqual([]);
    });

    test("without a text does nothing", async () => {
        await connect();
        sync.left(KEY);
        await pass(10_000);
        expect(sent).toHaveLength(1);
    });

    test("is told again when the save wasn't based on the newest draft", async () => {
        await connectWith("a", 1);
        type("ab");
        sync.left(KEY);
        await answerSave({ status: "stale", draft: draftOf("ac", 2, { editedBy: "mac" }) });
        expect(lastSave()).toMatchObject({ text: "ab\n\nac", left: true });
    });

    test("is told again when the save was lost with the connection", async () => {
        await connectWith("a", 1);
        type("ab");
        sync.left(KEY);
        sync.disconnected(BACKEND);
        await connect([draftOf("a", 1)]);
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ text: "ab", left: true });
    });

    test.each([
        ["refused", new RequestRefusedError("not now")],
        ["timed out", new Error("timed out")],
    ])("is told again when the save %s", async (_, error) => {
        await connectWith("a", 1);
        type("ab");
        sync.left(KEY);
        await answerSave(error);
        void sync.connected(BACKEND, transport);
        await answer(MSG.CHAT_DRAFT_LIST, list([draftOf("a", 1)]));
        expect(saves()).toHaveLength(2);
        expect(lastSave()).toMatchObject({ text: "ab", left: true });
    });

    test("isn't told by a stale save when the owner is still there", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        await answerSave({ status: "stale", draft: draftOf("ac", 2, { editedBy: "mac" }) });
        expect(saves()).toHaveLength(2);
        expect(lastSave().left).toBeUndefined();
    });

    test("isn't told again when the owner typed on meanwhile", async () => {
        await connectWith("a", 1);
        type("ab");
        sync.left(KEY);
        type("abc");
        await answerSave({ status: "stale", draft: draftOf("ac", 2, { editedBy: "mac" }) });
        await pass(800);
        expect(saves()).toHaveLength(2);
        expect(lastSave().left).toBeUndefined();
    });

    test("a new edit cancels a leave that wasn't sent", async () => {
        await connectWith("a", 1);
        type("ab");
        await pass(800);
        sync.left(KEY);
        type("abc");
        await acceptSave(2);
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "abc" });
        expect(lastSave().left).toBeUndefined();
        await acceptSave(3);
        expect(count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
    });

    test("a text that was just cleared is saved at once", async () => {
        await connectWith("a", 1);
        type("");
        sync.left(KEY);
        await settle();
        expect(lastSave()).toMatchObject({ text: "" });
    });
});

describe("a text over the limit", () => {
    test("is saved as too long once, and again as text when it is shorter", async () => {
        await connect();
        type(LONG);
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "", tooLong: true });
        await acceptSave(1);
        type(`${LONG} and more`);
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        type("short");
        await pass(800);
        expect(lastSave()).toMatchObject({ text: "short", base: { draftId: "d1", revision: 1 } });
        expect(lastSave().tooLong).toBeUndefined();
    });

    test("isn't saved again because another device has one too", async () => {
        await connect();
        type(LONG);
        await pass(800);
        await acceptSave(1);
        sync.changed(BACKEND, draftOf("", 2, { editedBy: "mac", tooLong: true, emptiedAt: 0 }));
        await pass(10_000);
        expect(saves()).toHaveLength(1);
        expect(text()).toBe(LONG);
    });
});

test("after stop nothing is sent, and messages carry no draft", async () => {
    await connectWith("a", 1);
    type("ab");
    sync.stop();
    await pass(10_000);
    expect(saves()).toEqual([]);
    send();
    expect(promptPayload().draft).toBeUndefined();
});

test("stop leaves no timer", async () => {
    const connected = sync.connected(BACKEND, transport);
    type("a");
    await answer(MSG.CHAT_DRAFT_LIST, new Error("timed out"));
    await connected;
    sync.stop();
    expect(tasks).toEqual([]);
});

test("the record of an evicted chat goes with it", () => {
    const known: DraftSyncRecord = { ...NEW_DRAFT_RECORD, draftId: "d1", revision: 2 };
    store().applyRemoteDraft(KEY, "hello", known);
    store().setUnsentSince(KEY, "2026-12-24T10:00:00.000Z");
    store().forgetSession(BACKEND, "s1");
    expect(store().draftSyncBySession).toEqual({});
    expect(store().unsentSinceBySession).toEqual({});
    expect(text()).toBe("");
});
