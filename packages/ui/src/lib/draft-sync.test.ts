import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    MSG,
    type ChatDraft,
    type ChatDraftSavePayload,
    type ChatDraftSaveResponse,
} from "@taskflow/shared";
import { useSdkSessionStore, type DraftSyncRecord } from "@taskflow/session-ui";
import { resetBackend } from "@/stores/store-reset";
import { notifyBackendReady } from "./backend-ready";
import { closeConnection, openConnection } from "./connection-registry";
import { composerImages } from "./draft-images";
import { startDraftPersistence } from "./draft-persistence";
import { draftChatShown, startDraftSync } from "./draft-sync";
import { flushDrafts } from "./draft-writes";
import { createFakeImageDb } from "./fake-image-db";
import { startTestServer, type TestServer } from "./test-ws-server";

const KEY = "local:s1";
const TEXT_ENTRY = `taskflow.draft-synced.${KEY}`;

let server: TestServer;
let disk = createFakeImageDb();
let stops: Array<() => void> = [];
/** The backend's draft of the chat. */
let kept: ChatDraft | null = null;
/** From before drafts were synced. */
let isOldBackend = false;
/** Holds the answers to saves. */
let isSilent = false;
let onSave: () => void = () => {};

const chats = () => useSdkSessionStore.getState();
const text = () => chats().draftsBySession[KEY] ?? "";
const deviceId = () => localStorage.getItem("taskflow.draft-device") ?? "";
const requests = (type: string) =>
    server.received.filter((request) => request.type === type).map(({ payload }) => payload);
const saves = () => requests(MSG.CHAT_DRAFT_SAVE) as ChatDraftSavePayload[];

function draftOf(value: string, revision: number, changes: Partial<ChatDraft> = {}): ChatDraft {
    return {
        sessionId: "s1",
        draftId: "d1",
        revision,
        text: value,
        tooLong: false,
        emptiedAt: value === "" ? revision : 0,
        editedAt: "2026-12-24T10:00:00.000Z",
        editedBy: "phone",
        listed: false,
        devices: {},
        ...changes,
    };
}

const confirmed = (value: string, revision: number): DraftSyncRecord => ({
    draftId: "d1",
    revision,
    confirmedText: value,
    pending: null,
    editedAt: null,
});

function takeSave(save: ChatDraftSavePayload): ChatDraftSaveResponse {
    const base = kept && { draftId: kept.draftId, revision: kept.revision };
    if (kept && JSON.stringify(base) !== JSON.stringify(save.base)) {
        return { status: "stale", draft: kept };
    }
    const revision = (kept?.revision ?? 0) + 1;
    const devices = { [save.deviceId]: { saveId: save.saveId, revision, messageId: null } };
    kept = draftOf(save.text, revision, { editedBy: save.deviceId, devices });
    return { status: "saved", draft: kept };
}

function respond(type: string, payload: unknown): unknown {
    if (type === MSG.MASTER_SESSIONS_LIST) {
        return { sessions: [{ id: "s1", type: "claude", label: "Chat", createdAt: "" }] };
    }
    if (isOldBackend) return new Error(`Unknown message type: ${type}`);
    if (type === MSG.CHAT_DRAFT_LIST) return { drafts: kept ? [kept] : [], unreadable: [] };
    if (type !== MSG.CHAT_DRAFT_SAVE) return {};
    onSave();
    return isSilent ? new Promise(() => {}) : takeSave(payload as ChatDraftSavePayload);
}

const wait = (ms = 30) => Bun.sleep(ms);

function start(): void {
    // In the order of the app: the restore comes before the sync.
    stops = [startDraftPersistence({ imageDb: disk.db }), startDraftSync()];
}

function stop(): void {
    for (const end of stops.reverse()) end();
    stops = [];
}

/** What a new page finds: nothing in memory, only what is stored. */
async function relaunch(): Promise<void> {
    stop();
    useSdkSessionStore.setState({
        sessions: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
        queuedEditsBySession: {},
        submittedBySession: {},
        draftSyncBySession: {},
        unsentSinceBySession: {},
    });
    start();
    await wait(5);
}

async function connect(): Promise<void> {
    notifyBackendReady("local");
    await wait();
}

beforeEach(async () => {
    localStorage.clear();
    disk = createFakeImageDb();
    kept = null;
    isOldBackend = false;
    isSilent = false;
    onSave = () => {};
    server = startTestServer("local", respond);
    await openConnection("local", server.origin);
    await relaunch();
});

afterEach(() => {
    stop();
    closeConnection("local", "detach");
    resetBackend("local");
    server.stop();
    localStorage.clear();
});

test("a typed text is saved to the chat's machine, and one from another device shows up", async () => {
    await connect();
    chats().setDraft(KEY, "typed here");
    await wait(900);
    expect(saves()).toMatchObject([{ sessionId: "s1", text: "typed here", deviceId: deviceId() }]);
    expect(chats().draftSyncBySession[KEY]?.confirmedText).toBe("typed here");

    server.broadcast(MSG.CHAT_DRAFT_CHANGED, draftOf("typed there", 2, { listed: true }));
    await wait();
    expect(text()).toBe("typed there");
    expect(chats().unsentSinceBySession).toEqual({ [KEY]: "2026-12-24T10:00:00.000Z" });
});

test("the device keeps its id", async () => {
    const id = deviceId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    await relaunch();
    expect(deviceId()).toBe(id);
});

test("a text from before the sync is sent on connect as one the owner left", async () => {
    stop();
    localStorage.setItem(`taskflow.draft.${KEY}`, "from before");
    await relaunch();
    await connect();
    expect(saves()).toMatchObject([{ text: "from before", base: null, left: true }]);
    await flushDrafts();
    expect(localStorage.getItem(`taskflow.draft.${KEY}`)).toBeNull();
    expect(localStorage.getItem(TEXT_ENTRY)).toContain("from before");
});

test("a clearing that wasn't confirmed is sent after a relaunch", async () => {
    kept = draftOf("abc", 5);
    await connect();
    expect(text()).toBe("abc");
    isSilent = true;
    chats().setDraft(KEY, "");
    await relaunch();
    isSilent = false;
    await connect();
    expect(saves().at(-1)).toMatchObject({ text: "", base: { draftId: "d1", revision: 5 } });
    expect(text()).toBe("");
    expect(kept.text).toBe("");
    expect(localStorage.getItem(TEXT_ENTRY)).toBeNull();
});

test("a text cleared while its first save is open doesn't come back after a crash", async () => {
    await connect();
    isSilent = true;
    chats().setDraft(KEY, "abc");
    await wait(900);
    const [save] = saves();
    chats().setDraft(KEY, "");
    await relaunch();
    isSilent = false;
    // It had arrived.
    takeSave(save);
    await connect();
    expect(text()).toBe("");
    expect(saves().at(-1)).toMatchObject({ text: "", base: { draftId: "d1", revision: 1 } });
    expect(kept?.text).toBe("");
});

test("a confirmed text that was sent elsewhere is empty after a relaunch, without a save", async () => {
    kept = draftOf("abc", 5);
    await connect();
    await flushDrafts();
    await relaunch();
    expect(text()).toBe("abc");
    expect(chats().draftSyncBySession[KEY]).toEqual(confirmed("abc", 5));
    kept = draftOf("", 6);
    await connect();
    expect(text()).toBe("");
    expect(saves()).toEqual([]);
    expect(localStorage.getItem(TEXT_ENTRY)).toBeNull();
});

test("a save that went out is known after a crash, so the text isn't taken for a new one", async () => {
    await connect();
    let storedAtSave: string | null = null;
    onSave = () => (storedAtSave ??= localStorage.getItem(TEXT_ENTRY));
    isSilent = true;
    chats().setDraft(KEY, "abc");
    await wait(900);
    const [{ saveId }] = saves();
    expect(String(storedAtSave)).toContain(saveId);
    await relaunch();
    // The save arrived, and the text was sent from the phone.
    kept = draftOf("", 2, { devices: { [deviceId()]: { saveId, revision: 1, messageId: null } } });
    await connect();
    expect(text()).toBe("");
    expect(saves()).toHaveLength(1);
});

test("a lost message that arrived takes its text and image along, with the chat closed", async () => {
    await connect();
    composerImages(KEY).add("draft", [new File(["x"], "a.png", { type: "image/png" })]);
    const imageIds = composerImages(KEY)
        .list("draft")
        .map(({ id }) => id);
    chats().setDraft(KEY, "look");
    const messageId = chats().beginSubmit(KEY, { text: "look", imageIds, attachmentIds: ["a1"] });
    await flushDrafts();
    await relaunch();
    expect(text()).toBe("look");
    expect(composerImages(KEY).list("draft")).toHaveLength(1);

    kept = draftOf("", 1, { devices: { [deviceId()]: { saveId: null, revision: 0, messageId } } });
    await connect();
    expect(text()).toBe("");
    expect(composerImages(KEY).list("draft")).toEqual([]);
    expect(disk.names()).toEqual([]);
    expect(chats().submittedBySession).toEqual({});
    expect(saves()).toEqual([]);
});

test("detaching a machine keeps text and record and sends nothing", async () => {
    kept = draftOf("abc", 5);
    await connect();
    chats().setDraft(KEY, "abc and more");
    closeConnection("local", "detach");
    resetBackend("local");
    await wait(900);
    expect(text()).toBe("abc and more");
    expect(chats().draftSyncBySession[KEY]).toMatchObject({ confirmedText: "abc", revision: 5 });
    expect(saves()).toEqual([]);

    await openConnection("local", server.origin);
    await connect();
    expect(saves()).toMatchObject([{ text: "abc and more", base: { draftId: "d1", revision: 5 } }]);
    expect(saves()[0].left).toBeUndefined();
});

test("a lost connection repeats an open save once it is back", async () => {
    await connect();
    isSilent = true;
    chats().setDraft(KEY, "abc");
    await wait(900);
    expect(saves()).toHaveLength(1);
    server.drop();
    await wait();
    isSilent = false;
    await openConnection("local", server.origin);
    await connect();
    expect(saves()).toHaveLength(2);
    expect(saves()[1]).toMatchObject({ saveId: saves()[0].saveId, text: "abc" });
    expect(chats().draftSyncBySession[KEY]?.confirmedText).toBe("abc");
});

test("nothing is tried without a connection", async () => {
    kept = draftOf("abc", 5);
    await connect();
    server.drop();
    await wait();
    chats().setDraft(KEY, "abc and more");
    await wait(900);
    expect(chats().draftSyncBySession[KEY]?.pending).toBeNull();
});

test("closing the window reports both chats of a split view", async () => {
    await connect();
    const hidden = [draftChatShown("local", "s1"), draftChatShown("local", "s2")];
    isSilent = true;
    chats().setDraft(KEY, "left side");
    chats().setDraft("local:s2", "right side");
    window.dispatchEvent(new Event("pagehide"));
    await wait();
    expect(saves()).toMatchObject([
        { sessionId: "s1", text: "left side", left: true },
        { sessionId: "s2", text: "right side", left: true },
    ]);
    for (const hide of hidden) hide();
});

test("with a backend from before the sync the text stays here", async () => {
    isOldBackend = true;
    await connect();
    chats().setDraft(KEY, "only here");
    await wait(900);
    expect(saves()).toEqual([]);
    await flushDrafts();
    await relaunch();
    await connect();
    expect(text()).toBe("only here");
    expect(saves()).toEqual([]);
});
