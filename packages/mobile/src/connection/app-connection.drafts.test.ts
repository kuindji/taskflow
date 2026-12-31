import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import * as mobileCore from "@taskflow/mobile-core";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import {
    MOBILE_PROTOCOL_VERSION,
    MSG,
    type ChatDraft,
    type ChatDraftSavePayload,
    type WsEvent,
} from "@taskflow/shared";

import type { SavedMachine } from "../lib/machines";

const disk = new Map<string, string>();
/** Every value that was ever written. */
let written: string[] = [];
/** Reading the stored drafts takes until this has settled. */
let reading: Promise<void> = Promise.resolve();
/** This many reads of the stored drafts fail. */
let failingReads = 0;

await mock.module("@react-native-async-storage/async-storage", () => ({
    default: {
        getItem: async (name: string) => {
            await reading;
            return disk.get(name) ?? null;
        },
        setItem: async (name: string, value: string) => {
            disk.set(name, value);
            written.push(value);
        },
        removeItem: async (name: string) => void disk.delete(name),
        getAllKeys: async () => {
            await reading;
            if (failingReads > 0) {
                failingReads -= 1;
                throw new Error("not readable");
            }
            return [...disk.keys()];
        },
        multiRemove: async (names: string[]) => names.forEach((name) => disk.delete(name)),
    },
}));

let machines: SavedMachine[] = [];
await mock.module("../native/secure-store", () => ({
    loadSavedMachines: async () => machines,
    saveSavedMachines: async (list: SavedMachine[]) => {
        machines = list;
    },
}));
await mock.module("../native/relay", () => ({
    relayStore: { keepOnly: () => Promise.resolve(), forget: () => Promise.resolve() },
}));
await mock.module("expo/fetch", () => ({ fetch: () => Promise.reject(new Error("offline")) }));
await mock.module("../native/device-name", () => ({ deviceName: () => "Phone" }));
await mock.module("../native/lifecycle", () => ({ createAppLifecycleSource: () => ({}) }));
await mock.module("../native/websocket", () => ({ createNativeWebSocket: () => ({}) }));

const clearedImages: string[][] = [];
await mock.module("../session/attachment-drafts-store", () => ({
    attachmentDrafts: {
        peek: () => ({ drafts: { clear: (ids: string[]) => clearedImages.push(ids) } }),
        disposeAll: () => {},
        disposeSession: () => {},
    },
}));

type Status = "connecting" | "connected" | "reconnecting";

/** The machine at the other end. */
class FakeClient {
    status: Status = "connecting";
    sent: { type: string; payload: unknown }[] = [];
    private readonly statusListeners = new Set<(status: Status) => void>();
    private readonly events = new Set<(event: WsEvent) => void>();
    private readonly reopened = new Set<() => void>();
    private hasOpened = false;

    constructor() {
        clients.push(this);
    }
    connect(): void {}
    retry(): void {}
    logout = () => Promise.resolve(true);
    close(): void {
        this.setStatus("connecting");
    }
    getStatus = () => this.status;
    setStatus(status: Status): void {
        this.status = status;
        for (const listener of this.statusListeners) listener(status);
    }
    /** A new socket has opened. */
    async open(): Promise<void> {
        const isFirst = !this.hasOpened;
        this.hasOpened = true;
        this.setStatus("connected");
        if (!isFirst) for (const handler of this.reopened) handler();
        await settle();
    }
    onStatusChange(listener: (status: Status) => void) {
        this.statusListeners.add(listener);
        return () => this.statusListeners.delete(listener);
    }
    subscribeEvents(listener: (event: WsEvent) => void) {
        this.events.add(listener);
        return () => this.events.delete(listener);
    }
    onReconnect(handler: () => void) {
        this.reopened.add(handler);
        return () => this.reopened.delete(handler);
    }
    emit(type: string, payload: unknown): void {
        for (const listener of this.events) listener({ type, payload });
    }
    async sendRequest(type: string, payload: unknown): Promise<unknown> {
        this.sent.push({ type, payload });
        const replies: Record<string, unknown> = {
            [MSG.SYSTEM_INFO]: { mobileProtocol: MOBILE_PROTOCOL_VERSION },
            [MSG.SETTINGS_GET]: { appearance: {} },
            [MSG.CHAT_DRAFT_LIST]: { drafts: listed, unreadable: [] },
        };
        if (type === MSG.CHAT_DRAFT_SAVE) return new Promise(() => {});
        return replies[type] ?? {};
    }
    count = (type: string) => this.sent.filter((request) => request.type === type).length;
}

const clients: FakeClient[] = [];
/** The drafts the machine has. */
let listed: ChatDraft[] = [];

const realCore = { ...mobileCore };
await mock.module("@taskflow/mobile-core", () => ({
    ...realCore,
    MobileClient: FakeClient,
    checkMobileProtocol: () => "ok",
}));

const { createAppConnection } = await import("./app-connection");
const { sessionUi } = await import("../session/session-ui-store");

const app = createAppConnection();
const chats = () => useSdkSessionStore.getState();
const machine = (id: string): SavedMachine => ({
    id,
    label: id,
    origin: `https://${id}`,
    token: `${id}.token`,
    pairedAt: "2026-12-24T00:00:00Z",
});
const client = () => clients.at(-1) as FakeClient;
const keyOf = (sessionId: string) =>
    makeSdkSessionKey(app.getSnapshot().scope?.backendId ?? "", sessionId);
const entry = (text: string) => JSON.stringify({ text, sync: null, at: Date.now() });
const storedText = (name: string) =>
    (JSON.parse(disk.get(name) ?? "null") as { text: string } | null)?.text;

async function settle(ms = 5): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}
async function connect(id: string): Promise<void> {
    await app.controller.switchTo(id);
    await client().open();
}

function draft(overrides: Partial<ChatDraft>): ChatDraft {
    return {
        sessionId: "s1",
        draftId: "d1",
        revision: 1,
        emptiedAt: 0,
        text: "",
        tooLong: false,
        editedBy: "mac",
        editedAt: "2026-12-24T10:00:00.000Z",
        listed: false,
        devices: {},
        ...overrides,
    };
}

machines = [machine("m-0"), machine("m-1"), machine("m-2")];
await app.controller.init();

beforeEach(async () => {
    for (const name of [...disk.keys()]) {
        if (name.startsWith("taskflow.draft.")) disk.delete(name);
    }
    written = [];
    listed = [];
    clearedImages.length = 0;
    reading = Promise.resolve();
    failingReads = 0;
});
afterEach(async () => {
    // Each test starts on another machine.
    await app.controller.switchTo("m-0");
    await settle();
});

describe("drafts of a connection", () => {
    test("stored texts are in the store before the machine's drafts are asked for", async () => {
        disk.set("taskflow.draft.m-1.s1", entry("from storage"));
        let isRead = () => {};
        reading = new Promise((resolve) => {
            isRead = resolve;
        });
        await connect("m-1");
        client().emit(MSG.CHAT_DRAFT_CHANGED, draft({ text: "too early" }));
        expect(chats().draftsBySession).toEqual({});
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(0);
        // No chat shows an empty input meanwhile.
        expect(client().count(MSG.TASK_LIST)).toBe(0);
        isRead();
        await settle();
        expect(chats().draftsBySession[keyOf("s1")]).toBe("from storage");
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(1);
        const save = client().sent.find(({ type }) => type === MSG.CHAT_DRAFT_SAVE);
        expect(save?.payload as ChatDraftSavePayload).toMatchObject({
            sessionId: "s1",
            text: "from storage",
        });
    });

    test("another device's text arrives, and a listed one has its time", async () => {
        await connect("m-1");
        client().emit(MSG.CHAT_DRAFT_CHANGED, draft({ text: "from the Mac", listed: true }));
        expect(chats().draftsBySession[keyOf("s1")]).toBe("from the Mac");
        expect(chats().unsentSinceBySession[keyOf("s1")]).toBe("2026-12-24T10:00:00.000Z");
    });

    test("each new socket loads the drafts again, and so does one that proved alive", async () => {
        await connect("m-1");
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(1);
        client().setStatus("reconnecting");
        await client().open();
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(2);
        // Back after a long time: the same socket answers a probe, without a new handshake.
        client().setStatus("reconnecting");
        client().setStatus("connected");
        await settle();
        expect(client().count(MSG.SYSTEM_INFO)).toBe(2);
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(3);
        // A failed load that is tried again isn't a new connection.
        await app.reloadData();
        expect(client().count(MSG.CHAT_DRAFT_LIST)).toBe(3);
    });

    test("nothing is saved while the connection is down", async () => {
        await connect("m-1");
        client().setStatus("reconnecting");
        chats().setDraft(keyOf("s1"), "offline");
        app.chatLeft(keyOf("s1"));
        await settle();
        expect(client().count(MSG.CHAT_DRAFT_SAVE)).toBe(0);
        await client().open();
        expect(client().count(MSG.CHAT_DRAFT_SAVE)).toBe(1);
    });

    test("switching machines keeps the first one's drafts and sends nothing for it", async () => {
        await connect("m-1");
        const first = client();
        chats().setDraft(keyOf("s1"), "half a thou");
        await connect("m-2");
        expect(chats().draftsBySession).toEqual({});
        expect(first.count(MSG.CHAT_DRAFT_SAVE)).toBe(0);
        expect(client().count(MSG.CHAT_DRAFT_SAVE)).toBe(0);
        expect(storedText("taskflow.draft.m-1.s1")).toBe("half a thou");
        await connect("m-1");
        expect(chats().draftsBySession).toEqual({ [keyOf("s1")]: "half a thou" });
        expect(client().count(MSG.CHAT_DRAFT_SAVE)).toBe(1);
    });

    test("a restore that ends after the switch puts nothing into the store", async () => {
        disk.set("taskflow.draft.m-1.s1", entry("for the first"));
        let isRead = () => {};
        reading = new Promise((resolve) => {
            isRead = resolve;
        });
        await connect("m-1");
        const first = client();
        await app.controller.switchTo("m-2");
        isRead();
        await settle();
        expect(chats().draftsBySession).toEqual({});
        expect(first.count(MSG.CHAT_DRAFT_LIST)).toBe(0);
        expect(storedText("taskflow.draft.m-1.s1")).toBe("for the first");
    });

    test("a slow restore of the machine before doesn't take over the storage", async () => {
        let isRead = () => {};
        reading = new Promise((resolve) => {
            isRead = resolve;
        });
        await connect("m-1");
        await connect("m-2");
        isRead();
        await settle();
        chats().setDraft(keyOf("s1"), "for the second");
        await app.flushDrafts();
        expect(storedText("taskflow.draft.m-2.s1")).toBe("for the second");
    });

    test("a read that failed is tried again", async () => {
        disk.set("taskflow.draft.m-1.s1", entry("from storage"));
        failingReads = 1;
        await connect("m-1");
        await settle(300);
        expect(chats().draftsBySession[keyOf("s1")]).toBe("from storage");
    });

    test("without a readable storage the chats work, and what it has isn't replaced", async () => {
        const json = entry("a long unsaved text");
        disk.set("taskflow.draft.m-1.s1", json);
        listed = [draft({ text: "a long" })];
        failingReads = Number.POSITIVE_INFINITY;
        await connect("m-1");
        await settle(800);
        expect(client().count(MSG.TASK_LIST)).toBe(1);
        expect(chats().draftsBySession[keyOf("s1")]).toBe("a long");
        chats().setDraft(keyOf("s1"), "");
        await app.flushDrafts();
        expect(disk.get("taskflow.draft.m-1.s1")).toBe(json);
    });

    test("a chat that ended takes its entry with it", async () => {
        await connect("m-1");
        chats().setDraft(keyOf("s1"), "hello");
        await app.flushDrafts();
        expect(storedText("taskflow.draft.m-1.s1")).toBe("hello");
        client().emit(MSG.SESSION_EXITED, { sessionId: "s1", exitCode: 0 });
        await app.flushDrafts();
        expect(disk.has("taskflow.draft.m-1.s1")).toBe(false);
    });

    test("leaving a chat saves its text at once and tells it", async () => {
        await connect("m-1");
        chats().setDraft(keyOf("s1"), "going home");
        app.chatLeft(keyOf("s1"));
        expect(client().sent.at(-1)).toMatchObject({
            type: MSG.CHAT_DRAFT_SAVE,
            payload: { text: "going home", left: true },
        });
    });

    test("a chat that is shown somewhere else a moment later wasn't left", async () => {
        await connect("m-1");
        const key = keyOf("s1");
        const hideScreen = app.chatShown(key);
        client().emit(MSG.CHAT_DRAFT_CHANGED, draft({ text: "half a thought" }));
        // The window got wider: the chat moves from its own screen into the pane.
        hideScreen();
        await settle(50);
        const hidePane = app.chatShown(key);
        await settle(600);
        expect(client().count(MSG.CHAT_DRAFT_LEAVE)).toBe(0);
        hidePane();
        await settle(600);
        expect(client().count(MSG.CHAT_DRAFT_LEAVE)).toBe(1);
    });

    test("a chat of the connection before tells the machine nothing", async () => {
        await connect("m-1");
        const key = keyOf("s1");
        const hide = app.chatShown(key);
        chats().setDraft(key, "for the first");
        await connect("m-2");
        const before = client().sent.length;
        hide();
        app.chatLeft(key);
        await settle(600);
        expect(client().sent.length).toBe(before);
    });

    test("a message that arrived although its answer was lost takes its images and error along", async () => {
        await connect("m-1");
        const key = keyOf("s1");
        chats().setDraft(key, "hello");
        const id = chats().beginSubmit(key, {
            text: "hello",
            imageIds: [],
            attachmentIds: ["a1"],
        });
        chats().endSubmit(key, id, "unknown");
        sessionUi.setComposerError(key, "Connection lost");
        await settle();
        const deviceId = disk.get("taskflow.draft-device") ?? "";
        expect(deviceId).not.toBe("");
        listed = [
            draft({
                revision: 2,
                emptiedAt: 2,
                devices: { [deviceId]: { saveId: null, revision: 2, messageId: id } },
            }),
        ];
        client().setStatus("reconnecting");
        await client().open();
        expect(chats().draftsBySession[key]).toBeUndefined();
        expect(chats().submittedBySession[key]).toBeUndefined();
        expect(clearedImages).toEqual([["a1"]]);
    });

    test("a secret typed into a key request's card is never stored", async () => {
        await connect("m-1");
        sessionUi.typeSecret(keyOf("s1"), "card", "value", "sk-very-secret");
        chats().setDraft(keyOf("s1"), "hello");
        app.chatLeft(keyOf("s1"));
        await app.flushDrafts();
        expect(written.length).toBeGreaterThan(0);
        expect([...written, ...disk.values()].join()).not.toContain("sk-very-secret");
    });

    test("a machine that is removed takes its stored drafts with it", async () => {
        await connect("m-2");
        chats().setDraft(keyOf("s1"), "for nobody");
        disk.set("taskflow.draft.m-1.s1", entry("stays"));
        await app.controller.remove("m-2");
        await settle();
        const names = [...disk.keys()].filter((name) => name.startsWith("taskflow.draft."));
        expect(names).toEqual(["taskflow.draft.m-1.s1"]);
        // Also one that isn't connected.
        await app.controller.remove("m-1");
        await settle();
        expect(disk.has("taskflow.draft.m-1.s1")).toBe(false);
    });
});
