import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type DraftSyncRecord,
} from "@taskflow/session-ui/core";

import { createDraftStorage, type DraftStorage, type DraftStorageBackend } from "./draft-storage";

const DAY = 24 * 60 * 60 * 1000;
const FIRST = "mobile:m-1:1";
const SECOND = "mobile:m-1:2";
const OTHER = "mobile:m-2:3";
const KEY = makeSdkSessionKey(FIRST, "s1");
const NAME = "taskflow.draft.m-1.s1";

const disk = new Map<string, string>();
/** Every value that was ever written. */
let writes: string[] = [];
let full = false;
/** Listing or deleting several entries fails. */
let failing: "list" | "delete" | null = null;
/** The entries that can't be read. */
let unreadable: string[] = [];
let clock = 1_000 * DAY;
let timers: { at: number; run: () => void }[] = [];
let storage: DraftStorage;
const stops: (() => void)[] = [];

const backend: DraftStorageBackend = {
    getAllKeys: async () => {
        if (failing === "list") throw new Error("not listed");
        return [...disk.keys()];
    },
    getItem: async (name) => {
        if (unreadable.includes(name)) throw new Error("unreadable");
        return disk.get(name) ?? null;
    },
    setItem: async (name, value) => {
        if (full) throw new Error("full");
        disk.set(name, value);
        writes.push(value);
    },
    removeItem: async (name) => void disk.delete(name),
    multiRemove: async (names) => {
        if (failing === "delete") throw new Error("not deleted");
        names.forEach((name) => disk.delete(name));
    },
};

const chats = () => useSdkSessionStore.getState();
const record = (overrides: Partial<DraftSyncRecord> = {}): DraftSyncRecord => ({
    draftId: "d1",
    revision: 4,
    confirmedText: "",
    pending: null,
    editedAt: null,
    ...overrides,
});
const stored = (name = NAME) => {
    const json = disk.get(name);
    return json === undefined ? null : (JSON.parse(json) as Record<string, unknown>);
};

function advance(ms: number): void {
    clock += ms;
    const due = timers.filter(({ at }) => at <= clock);
    timers = timers.filter(({ at }) => at > clock);
    for (const { run } of due) run();
}

/** The writes that were started have ended. */
async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

function newStorage(): DraftStorage {
    return createDraftStorage({
        storage: backend,
        now: () => clock,
        schedule: (run, ms) => {
            const timer = { at: clock + ms, run };
            timers.push(timer);
            return () => {
                timers = timers.filter((other) => other !== timer);
            };
        },
    });
}

/** What the app does on a connection. Returns what it does before the stores are reset. */
async function connect(machineId: string, backendId: string): Promise<() => void> {
    await storage.restore(machineId, backendId, () => true);
    const stop = storage.follow(machineId, backendId);
    stops.push(stop);
    return stop;
}

function submit(text: string, key = KEY): string {
    return chats().beginSubmit(key, { text, imageIds: [], attachmentIds: ["a1"] });
}

beforeEach(() => {
    disk.clear();
    writes = [];
    full = false;
    failing = null;
    unreadable = [];
    timers = [];
    storage = newStorage();
});
afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    for (const id of [FIRST, SECOND, OTHER]) chats().clearBackend(id);
});

describe("draft storage", () => {
    test("text, record and an open send come back under a new connection number", async () => {
        const stop = await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello there");
        chats().setDraftSync(KEY, record({ confirmedText: "hello" }));
        const clientMessageId = submit("hello there");
        await settle();

        // The app is killed, so nothing is written any more, and started again.
        const atKill = [...disk];
        stop();
        await settle();
        disk.clear();
        for (const [name, value] of atKill) disk.set(name, value);
        chats().clearBackend(FIRST);
        storage = newStorage();
        await connect("m-1", SECOND);
        const key = makeSdkSessionKey(SECOND, "s1");
        expect(chats().draftsBySession[key]).toBe("hello there");
        expect(chats().draftSyncBySession[key]).toEqual(record({ confirmedText: "hello" }));
        expect(chats().submittedBySession[key]).toMatchObject({
            clientMessageId,
            text: "hello there",
            answer: "unknown",
        });
    });

    test("a pause in the typing is written once, with the newest text", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "a");
        advance(200);
        chats().setDraft(KEY, "ab");
        await settle();
        expect(writes).toEqual([]);
        advance(100);
        await settle();
        expect(writes).toHaveLength(1);
        expect(stored()).toMatchObject({ text: "ab", at: clock });
    });

    test("a send that has just begun is stored without waiting", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello");
        submit("hello");
        await settle();
        expect(stored()).toMatchObject({
            text: "hello",
            submitted: { text: "hello", answer: "open" },
        });
    });

    test("a save's id is stored without waiting", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello");
        const pending = { saveId: "save-1", text: "hello", base: null };
        chats().setDraftSync(KEY, record({ pending }));
        await settle();
        expect(stored()).toMatchObject({ text: "hello", sync: { pending } });
    });

    test("after a taken send no entry holds the sent text without the message", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello");
        chats().setDraftSync(KEY, record({ confirmedText: "hel" }));
        const id = submit("hello");
        await settle();
        chats().setDraft(KEY, "hello and more");
        // The composer takes the sent text out a moment after the send has ended.
        chats().endSubmit(KEY, id, "taken");
        await Promise.resolve();
        chats().setDraft(KEY, "and more");
        const before = writes.length;
        advance(0);
        await settle();
        expect(writes).toHaveLength(before + 1);
        expect(stored()).toMatchObject({ text: "and more" });
        for (const value of writes) {
            const entry = JSON.parse(value) as { text: string; submitted?: unknown };
            if (entry.text.startsWith("hello")) expect(entry.submitted).toBeDefined();
        }
    });

    test("another machine's drafts stay stored and come back", async () => {
        const stop = await connect("m-1", FIRST);
        chats().setDraft(KEY, "for the first");
        // As the app does it: detach, then the reset.
        stop();
        chats().clearBackend(FIRST);
        await connect("m-2", OTHER);
        expect(chats().draftsBySession).toEqual({});
        chats().setDraft(makeSdkSessionKey(OTHER, "s1"), "for the second");
        stops.pop()?.();
        chats().clearBackend(OTHER);
        await connect("m-1", SECOND);
        expect(chats().draftsBySession).toEqual({
            [makeSdkSessionKey(SECOND, "s1")]: "for the first",
        });
        expect(stored("taskflow.draft.m-2.s1")).toMatchObject({ text: "for the second" });
    });

    test("a closed chat's entry is deleted, and an emptied text isn't restored", async () => {
        await connect("m-1", FIRST);
        const other = makeSdkSessionKey(FIRST, "s2");
        chats().setDraft(KEY, "one");
        chats().setDraft(other, "two");
        advance(300);
        await settle();
        chats().forgetSession(FIRST, "s1");
        chats().setDraft(other, "");
        advance(300);
        await settle();
        expect([...disk.keys()]).toEqual([]);
    });

    test("that a text was cleared is kept until the backend knows", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "one");
        chats().setDraftSync(KEY, record({ confirmedText: "one" }));
        chats().setDraft(KEY, "");
        await settle();
        expect(stored()).toMatchObject({ text: "", sync: { confirmedText: "one" } });
        chats().setDraftSync(KEY, record({ revision: 5 }));
        advance(300);
        await settle();
        expect(stored()).toBeNull();
    });

    test("a cleared text doesn't come back when the storage is full", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "one");
        chats().setDraftSync(KEY, record({ confirmedText: "one" }));
        advance(300);
        await settle();
        full = true;
        chats().setDraft(KEY, "");
        await settle();
        expect(stored()).toBeNull();
    });

    test("a write that failed is repeated with the next flush", async () => {
        await connect("m-1", FIRST);
        full = true;
        chats().setDraft(KEY, "one");
        advance(300);
        await settle();
        full = false;
        await storage.flush();
        expect(stored()).toMatchObject({ text: "one" });
    });

    test("a text that couldn't be written is still there after a switch and back", async () => {
        const stop = await connect("m-1", FIRST);
        full = true;
        chats().setDraft(KEY, "one");
        stop();
        chats().clearBackend(FIRST);
        await settle();
        await connect("m-1", SECOND);
        expect(chats().draftsBySession).toEqual({ [makeSdkSessionKey(SECOND, "s1")]: "one" });
        full = false;
        await storage.flush();
        expect(stored()).toMatchObject({ text: "one" });
    });

    test("a save that follows a taken message at once has its id stored", async () => {
        await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello and more");
        const id = submit("hello");
        chats().setDraft(KEY, "and more");
        chats().endSubmit(KEY, id, "taken");
        const pending = { saveId: "save-2", text: "and more", base: null };
        chats().setDraftSync(KEY, record({ pending }));
        await settle();
        expect(stored()).toMatchObject({ text: "and more", sync: { pending } });
    });

    test("an entry that can't be read costs no other one, and isn't replaced", async () => {
        const entry = (text: string) => JSON.stringify({ text, sync: null, at: clock });
        disk.set(NAME, entry("a long unsaved text"));
        disk.set("taskflow.draft.m-1.s2", entry("two"));
        disk.set("taskflow.draft.m-2.s1", entry("another machine"));
        unreadable = [NAME, "taskflow.draft.m-2.s1"];
        const stop = await connect("m-1", FIRST);
        expect(chats().draftsBySession).toEqual({ [makeSdkSessionKey(FIRST, "s2")]: "two" });
        // The backend's older text comes, and goes again.
        chats().applyRemoteDraft(KEY, "a long", record({ confirmedText: "a long" }));
        advance(300);
        chats().applyRemoteDraft(KEY, "", record());
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        unreadable = [];
        await connect("m-1", SECOND);
        expect(chats().draftsBySession[makeSdkSessionKey(SECOND, "s1")]).toBe(
            "a long unsaved text",
        );
        expect(disk.has("taskflow.draft.m-2.s1")).toBe(true);
    });

    test("an outdated entry that can't be deleted doesn't stop the others", async () => {
        disk.set("taskflow.draft.m-2.old", "not json");
        disk.set(NAME, JSON.stringify({ text: "hello", sync: null, at: clock }));
        failing = "delete";
        await connect("m-1", FIRST);
        expect(chats().draftsBySession[KEY]).toBe("hello");
        chats().setDraft(KEY, "");
        await storage.flush();
        expect(stored()).toBeNull();
    });

    test("a text that couldn't be written, then read, doesn't come back once it is cleared", async () => {
        const stop = await connect("m-1", FIRST);
        chats().setDraft(KEY, "old");
        await storage.flush();
        full = true;
        chats().setDraft(KEY, "newer");
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        await settle();
        unreadable = [NAME];
        await connect("m-1", SECOND);
        const key = makeSdkSessionKey(SECOND, "s1");
        expect(chats().draftsBySession[key]).toBe("newer");
        full = false;
        chats().setDraft(key, "");
        await storage.flush();
        chats().clearBackend(SECOND);
        unreadable = [];
        await connect("m-1", FIRST);
        expect(chats().draftsBySession[KEY]).toBeUndefined();
        expect(stored()).toBeNull();
    });

    test("a text whose write is repeated during a restore is restored", async () => {
        const stop = await connect("m-1", FIRST);
        chats().setDraft(KEY, "old");
        await storage.flush();
        full = true;
        chats().setDraft(KEY, "newer");
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        await settle();
        full = false;
        const connected = connect("m-1", SECOND);
        void storage.flush();
        await connected;
        const key = makeSdkSessionKey(SECOND, "s1");
        expect(chats().draftsBySession[key]).toBe("newer");
        // What is on the disk by now is known too.
        chats().setDraft(key, "old");
        await storage.flush();
        expect(stored()?.text).toBe("old");
    });

    test("a removed machine's text that couldn't be written isn't written later", async () => {
        const stop = await connect("m-1", FIRST);
        full = true;
        chats().setDraft(KEY, "for nobody");
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        await settle();
        failing = "list";
        await storage.forgetMachine("m-1").catch(() => {});
        full = false;
        await storage.flush();
        expect(stored()).toBeNull();
    });

    test("nor by a flush while the machine is being removed", async () => {
        const stop = await connect("m-1", FIRST);
        full = true;
        chats().setDraft(KEY, "for nobody");
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        await settle();
        full = false;
        const removed = storage.forgetMachine("m-1");
        await storage.flush();
        await removed;
        expect(stored()).toBeNull();
    });

    test("the same text typed again after its entry expired is stored", async () => {
        const stop = await connect("m-1", FIRST);
        chats().setDraft(KEY, "hello");
        await storage.flush();
        stop();
        chats().clearBackend(FIRST);
        clock += 31 * DAY;
        await connect("m-1", SECOND);
        expect(stored()).toBeNull();
        chats().setDraft(makeSdkSessionKey(SECOND, "s1"), "hello");
        await storage.flush();
        expect(stored()?.text).toBe("hello");
    });

    test("an entry of 31 days or an unreadable one is deleted, one of 29 days is restored", async () => {
        const entry = (days: number) =>
            JSON.stringify({ text: `${days} days`, sync: null, at: clock - days * DAY });
        disk.set("taskflow.draft.m-1.old", entry(31));
        disk.set("taskflow.draft.m-2.old", entry(31));
        disk.set("taskflow.draft.m-1.new", entry(29));
        disk.set("taskflow.draft.m-1.broken", "{");
        disk.set("taskflow.draft-device", "phone");
        await connect("m-1", FIRST);
        await settle();
        expect([...disk.keys()].sort()).toEqual([
            "taskflow.draft-device",
            "taskflow.draft.m-1.new",
        ]);
        expect(chats().draftsBySession).toEqual({
            [makeSdkSessionKey(FIRST, "new")]: "29 days",
        });
    });

    test("what was typed before the end of the restore stays", async () => {
        disk.set(NAME, JSON.stringify({ text: "stored", sync: null, at: clock }));
        const restored = storage.restore("m-1", FIRST, () => true);
        chats().setDraft(KEY, "typed");
        await restored;
        stops.push(storage.follow("m-1", FIRST));
        expect(chats().draftsBySession[KEY]).toBe("typed");
        await storage.flush();
        expect(stored()).toMatchObject({ text: "typed" });
    });

    test("a restore that ends after the connection was left changes nothing", async () => {
        disk.set(NAME, JSON.stringify({ text: "stored", sync: null, at: clock }));
        let isCurrent = true;
        const restored = storage.restore("m-1", FIRST, () => isCurrent);
        isCurrent = false;
        await restored;
        expect(chats().draftsBySession).toEqual({});
        expect(stored()).toMatchObject({ text: "stored" });
    });

    test("flush writes what waits, and a removed machine's drafts are deleted", async () => {
        const stop = await connect("m-1", FIRST);
        disk.set("taskflow.draft.m-2.s1", JSON.stringify({ text: "x", sync: null, at: clock }));
        chats().setDraft(KEY, "going home");
        await storage.flush();
        expect(stored()).toMatchObject({ text: "going home" });
        chats().setDraft(KEY, "going home now");
        stop();
        await storage.forgetMachine("m-1");
        expect([...disk.keys()]).toEqual(["taskflow.draft.m-2.s1"]);
    });
});
