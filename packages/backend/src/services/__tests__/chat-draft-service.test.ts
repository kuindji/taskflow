import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChatDraft, ChatDraftSavePayload, ChatDraftSaveResponse } from "@taskflow/shared";
import { mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { deferred } from "../../../tests/deferred";
import { expectRejects } from "../../../tests/expect-rejects";
import { createChatDraftService } from "../chat-draft-service";

const START = Date.parse("2026-12-24T10:00:00.000Z");
const MINUTE = 60_000;

let root: string;
let dir: string;
let now: number;
let timers: Set<{ at: number; run: () => void }>;
let published: ChatDraft[];
let chatState: "open" | "closed" | "unknown";
let beforeState: () => Promise<void>;
let saveCount: number;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "chat-drafts-"));
    dir = join(root, "main");
    now = START;
    timers = new Set();
    published = [];
    chatState = "open";
    beforeState = async () => {};
    saveCount = 0;
});

afterEach(() => rm(root, { recursive: true, force: true }));

function create() {
    return createChatDraftService({
        dir,
        chatState: async () => {
            await beforeState();
            return chatState;
        },
        publish: async (draft) => {
            published.push(draft);
        },
        now: () => now,
        schedule: (run, ms) => {
            const timer = { at: now + ms, run };
            timers.add(timer);
            return () => timers.delete(timer);
        },
    });
}
type Service = ReturnType<typeof create>;

/** A service after a restart: the timers of the one before are gone. */
async function start(): Promise<Service> {
    timers.clear();
    const service = create();
    await service.init();
    return service;
}

async function advance(service: Service, ms: number): Promise<void> {
    now += ms;
    for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
    }
    // Behind whatever the timers queued.
    await service.leave({ sessionId: "chat", deviceId: "nobody", draftId: "none" });
}

function payload(text: string, over: Partial<ChatDraftSavePayload> = {}): ChatDraftSavePayload {
    saveCount += 1;
    return {
        sessionId: "chat",
        deviceId: "mac",
        saveId: `save-${saveCount}`,
        base: null,
        text,
        editedAgoMs: 0,
        ...over,
    };
}

const baseOf = ({ draftId, revision }: ChatDraft) => ({ draftId, revision });

function draftOf(response: ChatDraftSaveResponse): ChatDraft {
    if (response.status === "gone") throw new Error("The draft is gone");
    return response.draft;
}

/** Saves on top of the current draft. */
async function save(service: Service, text: string, over: Partial<ChatDraftSavePayload> = {}) {
    const current = service.list().drafts.find(({ sessionId }) => sessionId === "chat");
    return draftOf(
        await service.save(payload(text, { base: current ? baseOf(current) : null, ...over })),
    );
}

const current = (service: Service) => service.list().drafts[0];
const readStored = async (id = "chat"): Promise<unknown> =>
    JSON.parse(await readFile(join(dir, `${id}.json`), "utf-8"));

describe("when a draft is listed", () => {
    test("a minute after the last edit, and it is published once", async () => {
        const service = await start();
        const first = await service.save(payload("hello"));
        expect(first).toEqual({
            status: "saved",
            draft: {
                sessionId: "chat",
                draftId: expect.any(String) as string,
                revision: 1,
                text: "hello",
                tooLong: false,
                emptiedAt: 0,
                editedAt: "2026-12-24T10:00:00.000Z",
                editedBy: "mac",
                listed: false,
                devices: { mac: { saveId: "save-1", revision: 1, messageId: null } },
            },
        });
        expect(published).toEqual([draftOf(first)]);

        await advance(service, MINUTE - 1);
        expect(current(service).listed).toBe(false);
        expect(published).toHaveLength(1);

        await advance(service, 1);
        expect(current(service)).toEqual({ ...draftOf(first), listed: true });
        expect(published).toEqual([draftOf(first), { ...draftOf(first), listed: true }]);

        await advance(service, 10 * MINUTE);
        expect(published).toHaveLength(2);
    });

    test("at once when it is saved on leaving, until the next edit starts a new minute", async () => {
        const service = await start();
        expect((await save(service, "hello", { left: true })).listed).toBe(true);
        await advance(service, MINUTE);
        expect(published).toHaveLength(1);

        expect((await save(service, "hello you")).listed).toBe(false);
        await advance(service, MINUTE - 1);
        expect(current(service).listed).toBe(false);
        await advance(service, 1);
        expect(current(service).listed).toBe(true);
    });

    test("at once when the chat is left after the save", async () => {
        const service = await start();
        const draft = await save(service, "hello");
        const leave = { sessionId: "chat", deviceId: "mac", draftId: draft.draftId };
        await service.leave(leave);
        expect(published.at(-1)).toEqual({ ...draft, listed: true });
        expect(current(service).listed).toBe(true);

        await service.leave(leave);
        await advance(service, MINUTE);
        expect(published).toHaveLength(2);
        // Also after a restart.
        expect(current(await start()).listed).toBe(true);
    });

    test("leaving counts only on the device of the last edit and for the current draft", async () => {
        const service = await start();
        const { draftId } = await save(service, "hello");
        await service.leave({ sessionId: "chat", deviceId: "phone", draftId });
        await service.leave({ sessionId: "chat", deviceId: "mac", draftId: "another" });
        await service.leave({ sessionId: "elsewhere", deviceId: "mac", draftId });
        expect(current(service).listed).toBe(false);
        expect(published).toHaveLength(1);
        expect(await readStored()).toMatchObject({ left: false });
    });

    test("an edit sent late keeps its time", async () => {
        const service = await start();
        const draft = await save(service, "hello", { editedAgoMs: 2 * MINUTE });
        expect(draft).toMatchObject({ editedAt: "2026-12-24T09:58:00.000Z", listed: true });
        const early = await save(service, "hello you", { editedAgoMs: -5_000 });
        expect(early).toMatchObject({ editedAt: "2026-12-24T10:00:00.000Z", listed: false });
    });

    test("never with only spaces and line breaks", async () => {
        const service = await start();
        expect(await save(service, "  \n", { left: true })).toMatchObject({
            text: "  \n",
            listed: false,
        });
        await advance(service, 2 * MINUTE);
        expect(current(service)).toMatchObject({ text: "  \n", listed: false });
        expect(published).toHaveLength(1);
    });

    test("a restart keeps the minute and the devices", async () => {
        const { devices } = await save(await start(), "hello");
        now += 30_000;
        const second = await start();
        expect(current(second)).toMatchObject({ text: "hello", listed: false, devices });
        await advance(second, 30_000 - 1);
        expect(published).toHaveLength(1);
        await advance(second, 1);
        expect(published).toHaveLength(2);
        expect(published[1]).toMatchObject({ text: "hello", listed: true, devices });
    });

    test("a clock set back doesn't delay it for longer than the timer runs", async () => {
        const service = await start();
        await save(service, "hello");
        now -= 30 * MINUTE;
        await start();
        for (const { at } of timers) expect(at - now).toBeLessThanOrEqual(MINUTE);
        expect(timers.size).toBe(1);
    });

    test("nothing is published after the service stopped", async () => {
        const service = await start();
        await save(service, "hello");
        await service.stop();
        expect(timers.size).toBe(0);
        await save(service, "hello you");
        expect(timers.size).toBe(0);
    });
});

describe("saving", () => {
    test("on an older revision is refused with the current text", async () => {
        const service = await start();
        const first = await save(service, "one");
        const second = await save(service, "two", { deviceId: "phone" });
        const before = await readStored();
        const publishedBefore = published.length;
        expect(await service.save(payload("three", { base: baseOf(first) }))).toEqual({
            status: "stale",
            draft: second,
        });
        expect(await service.save(payload("three"))).toEqual({ status: "stale", draft: second });
        expect(await readStored()).toEqual(before);
        expect(published).toHaveLength(publishedBefore);
    });

    test("the same save twice counts once, also after a later change", async () => {
        const service = await start();
        const request = payload("hello");
        const first = await service.save(request);
        expect(await service.save(request)).toEqual(first);
        expect(published).toHaveLength(1);
        const later = await save(service, "hello you", { deviceId: "phone" });
        expect(await service.save(request)).toEqual({ status: "saved", draft: later });
    });

    test("a failed write fails the request, and the repeated save writes it", async () => {
        const service = await start();
        await rm(dir, { recursive: true, force: true });
        await writeFile(dir, "in the way");
        const request = payload("hello");
        await expectRejects(service.save(request), /EEXIST|ENOTDIR/);
        expect(published.map(({ text }) => text)).toEqual(["hello"]);
        expect(current(service).text).toBe("hello");

        await rm(dir);
        const again = await service.save(request);
        expect(again).toMatchObject({ status: "saved", draft: { text: "hello", revision: 1 } });
        expect(published).toEqual([draftOf(again)]);
        expect(await readStored()).toMatchObject({ text: "hello" });
    });

    test("what could not be written is written when the service stops", async () => {
        const service = await start();
        await rm(dir, { recursive: true, force: true });
        await writeFile(dir, "in the way");
        await expectRejects(service.save(payload("hello")), /EEXIST|ENOTDIR/);
        await rm(dir);
        await service.stop();
        expect((await start()).list().drafts).toMatchObject([{ text: "hello", revision: 1 }]);
    });

    test("stopping doesn't bring back the text of a closed chat, or fail", async () => {
        const service = await start();
        await rm(dir, { recursive: true, force: true });
        await writeFile(dir, "in the way");
        await expectRejects(service.save(payload("hello")), /EEXIST|ENOTDIR/);
        await service.stop();
        await rm(dir);
        await service.forget("chat");
        await service.stop();
        expect((await start()).list().drafts).toEqual([]);
    });

    test("keeps what the device sent last, and only 20 devices", async () => {
        const service = await start();
        const { draftId, revision } = await save(service, "hello");
        await service.messageTaken("chat", {
            text: "hello",
            clientMessageId: "message-1",
            source: { deviceId: "mac", base: { draftId, revision }, saveId: null },
        });
        expect((await save(service, "more")).devices.mac).toEqual({
            saveId: "save-2",
            revision: 3,
            messageId: "message-1",
        });
        for (let i = 0; i < 19; i += 1) await save(service, `text ${i}`, { deviceId: `d-${i}` });
        await save(service, "mac again");
        const { devices } = await save(service, "one more", { deviceId: "d-19" });
        expect(Object.keys(devices)).toHaveLength(20);
        expect(devices).toHaveProperty("mac");
        expect(devices).not.toHaveProperty("d-0");
    });

    test("clearing the text notes the revision", async () => {
        const service = await start();
        await save(service, "hello");
        expect(await save(service, "")).toMatchObject({ revision: 2, text: "", emptiedAt: 2 });
        expect(await save(service, "new")).toMatchObject({ revision: 3, emptiedAt: 2 });
    });

    test("a text that is too long empties and unlists the stored one without clearing it", async () => {
        const service = await start();
        await save(service, "hello", { left: true });
        const draft = await save(service, "", { tooLong: true, left: true });
        expect(draft).toMatchObject({ text: "", tooLong: true, emptiedAt: 0, listed: false });
        expect(await save(service, "short")).toMatchObject({ text: "short", tooLong: false });
    });

    test("refuses an id that is no file name", async () => {
        const service = await start();
        await expectRejects(service.save(payload("x", { sessionId: "../evil" })), "Invalid");
        await expectRejects(service.forget("../evil"), "Invalid");
        expect(await readdir(root)).not.toContain("evil.json");
        expect(service.list().drafts).toEqual([]);
    });
});

describe("closed chats", () => {
    test("a save from before the closing is gone, a new one makes another draft", async () => {
        const service = await start();
        const old = await save(service, "hello");
        await service.forget("chat");
        expect(service.list()).toEqual({ drafts: [], unreadable: [] });
        expect(await readdir(dir)).toEqual([]);
        expect(await service.save(payload("hello you", { base: baseOf(old) }))).toEqual({
            status: "gone",
        });
        const next = await save(service, "new");
        expect(next.revision).toBe(1);
        expect(next.draftId).not.toBe(old.draftId);
        // The chat was closed and has a draft again.
        expect(await service.save(payload("late", { base: baseOf(old) }))).toEqual({
            status: "gone",
        });
        expect(current(service).text).toBe("new");
    });

    test("forgetting stops the minute", async () => {
        const service = await start();
        await save(service, "hello");
        await service.forget("chat");
        await advance(service, MINUTE);
        expect(published).toHaveLength(1);
    });

    test("a closed chat takes no save, and one that can't be looked up refuses it", async () => {
        const service = await start();
        chatState = "closed";
        expect(await service.save(payload("hello"))).toEqual({ status: "gone" });
        chatState = "unknown";
        await expectRejects(service.save(payload("hello")), "can't be read");
        expect(service.list().drafts).toEqual([]);
        expect(await readdir(dir)).toEqual([]);
    });

    test("a closing waits for a save that is under way, and wins", async () => {
        const service = await start();
        const looking = deferred();
        beforeState = () => looking.promise;
        const saving = service.save(payload("hello"));
        const forgetting = service.forget("chat");
        looking.resolve();
        expect((await saving).status).toBe("saved");
        await forgetting;
        expect(service.list().drafts).toEqual([]);
        expect(await readdir(dir)).toEqual([]);
    });

    test("the caller's check runs after the look-up and stops the save", async () => {
        const service = await start();
        const refuse = async () => {
            throw new Error("Not yours");
        };
        await expectRejects(service.save(payload("hello"), refuse), "Not yours");
        expect(service.list().drafts).toEqual([]);
        chatState = "closed";
        expect(await service.save(payload("hello"), refuse)).toEqual({ status: "gone" });
        chatState = "open";
        const { draftId } = await save(service, "hello");
        await expectRejects(
            service.leave({ sessionId: "chat", deviceId: "mac", draftId }, refuse),
            "Not yours",
        );
        expect(current(service).listed).toBe(false);
    });

    test("a message to a chat that was closed meanwhile leaves no draft", async () => {
        const service = await start();
        chatState = "closed";
        await service.messageTaken("chat", {
            text: "hello",
            clientMessageId: "message-1",
            source: { deviceId: "mac", base: null, saveId: null },
        });
        expect(service.list().drafts).toEqual([]);
    });

    test("the start-up sweep removes only chats that are gone for certain", async () => {
        const service = await start();
        await save(service, "a", { sessionId: "a", base: null });
        await save(service, "b", { sessionId: "b", base: null });
        await writeFile(join(dir, "c.corrupt"), "{");
        await writeFile(join(dir, "c.json.12.abc.tmp"), "{");
        expect(await service.sweep(null)).toBe(0);
        expect((await readdir(dir)).length).toBe(4);
        expect(await service.sweep(new Set(["a"]))).toBe(2);
        expect(await readdir(dir)).toEqual(["a.json"]);
        expect(service.list().drafts.map(({ sessionId }) => sessionId)).toEqual(["a"]);
    });
});

describe("a stored draft that can't be read", () => {
    async function corrupted() {
        const first = await start();
        const old = await save(first, "hello");
        await save(first, "other", { sessionId: "other", base: null });
        await writeFile(join(dir, "chat.json"), '{"text": "hel');
        return { old, service: await start() };
    }

    test("is set aside, and an old base makes a new draft", async () => {
        const { old, service } = await corrupted();
        const { drafts, unreadable } = service.list();
        expect(drafts.map(({ sessionId }) => sessionId)).toEqual(["other"]);
        expect(unreadable).toEqual(["chat"]);
        expect((await readdir(dir)).sort()).toEqual(["chat.corrupt", "other.json"]);
        // Also at the next start.
        expect((await start()).list().unreadable).toEqual(["chat"]);

        const answer = await service.save(payload("hello", { base: baseOf(old) }));
        expect(answer).toMatchObject({ status: "saved", draft: { revision: 1, text: "hello" } });
        expect(draftOf(answer).draftId).not.toBe(old.draftId);
        expect(service.list().unreadable).toEqual([]);
        expect((await start()).list().unreadable).toEqual([]);
    });

    test("a file of the wrong shape counts too", async () => {
        await start();
        await writeFile(join(dir, "chat.json"), '{"sessionId": "chat", "text": "hello"}');
        expect((await start()).list()).toEqual({ drafts: [], unreadable: ["chat"] });
    });

    test("closing the chat ends it", async () => {
        const { service } = await corrupted();
        await service.forget("chat");
        expect(service.list().unreadable).toEqual([]);
        expect(await readdir(dir)).toEqual(["other.json"]);
    });

    test("a message makes the new draft, and the next save fits it", async () => {
        const { old, service } = await corrupted();
        await service.messageTaken("chat", {
            text: "hello",
            clientMessageId: "message-1",
            source: { deviceId: "mac", base: baseOf(old), saveId: null },
        });
        expect(service.list().unreadable).toEqual([]);
        const draft = published.at(-1);
        if (!draft) throw new Error("Nothing published");
        expect(draft).toMatchObject({ text: "", devices: { mac: { messageId: "message-1" } } });
        expect(await service.save(payload("more", { base: baseOf(draft) }))).toMatchObject({
            status: "saved",
            draft: { text: "more" },
        });
    });
});

describe("a message is taken", () => {
    const sent = (text: string, base: ChatDraft | null, saveId: string | null = null) => ({
        text,
        clientMessageId: "message-1",
        source: { deviceId: "mac", base: base && baseOf(base), saveId },
    });

    test("from the current revision, a few letters behind", async () => {
        const service = await start();
        const draft = await save(service, "hel", { left: true });
        await service.messageTaken("chat", sent("hello", draft));
        expect(current(service)).toEqual({
            ...draft,
            revision: 2,
            text: "",
            emptiedAt: 2,
            listed: false,
            devices: { mac: { saveId: "save-1", revision: 1, messageId: "message-1" } },
        });
        expect(published.at(-1)).toEqual(current(service));
        expect(current(await start())).toEqual(current(service));
    });

    test("with a save that arrived on its way", async () => {
        const service = await start();
        const known = await save(service, "he");
        const { devices } = await save(service, "hel");
        const saveId = devices.mac.saveId;
        await service.messageTaken("chat", sent("hello", known, saveId));
        expect(current(service)).toMatchObject({ revision: 3, text: "", emptiedAt: 3 });
    });

    test("with a save another device has built on", async () => {
        const service = await start();
        const known = await save(service, "he");
        const { devices } = await save(service, "hel");
        await save(service, "something else", { deviceId: "phone" });
        await service.messageTaken("chat", sent("hello", known, devices.mac.saveId));
        expect(current(service)).toMatchObject({ text: "something else", emptiedAt: 0 });
    });

    test("another device's message in between took nothing out of the draft", async () => {
        for (const isRestarted of [false, true]) {
            for (const isAnswerKnown of [false, true]) {
                await rm(dir, { recursive: true, force: true });
                const first = await start();
                const draft = await save(first, "w101");
                const message = sent("ok", null);
                await first.messageTaken("chat", {
                    ...message,
                    source: { ...message.source, deviceId: "phone" },
                });
                expect(current(first)).toMatchObject({ text: "w101", revision: 2, emptiedAt: 0 });

                const service = isRestarted ? await start() : first;
                const source = isAnswerKnown
                    ? sent("w101 w103", draft)
                    : sent("w101 w103", null, draft.devices.mac.saveId);
                await service.messageTaken("chat", source);
                expect(current(service)).toMatchObject({ text: "", revision: 3, emptiedAt: 3 });
            }
        }
    });

    test("from a revision that the backend lost: another device's text stays", async () => {
        const service = await start();
        const known = await save(service, "mine");
        await save(service, "theirs", { deviceId: "phone" });
        await service.messageTaken("chat", sent("mine", { ...known, revision: 4 }));
        expect(current(service)).toMatchObject({ text: "theirs", emptiedAt: 0 });
    });

    test("another device's message in between took a part: the rest isn't what was sent", async () => {
        const service = await start();
        const known = await save(service, "Fix login and logout");
        const message = sent("Fix login", null);
        await service.messageTaken("chat", {
            ...message,
            source: { ...message.source, deviceId: "phone" },
        });
        expect(current(service)).toMatchObject({ text: "and logout", revision: 2 });
        await service.messageTaken("chat", sent("Please fix it", known));
        expect(current(service)).toMatchObject({ text: "and logout", revision: 3 });
    });

    test("another device added to the text: its addition stays", async () => {
        const service = await start();
        const known = await save(service, "Fix login");
        await save(service, "\nFix login and logout", { deviceId: "phone", left: true });
        await service.messageTaken("chat", sent("Fix login", known));
        expect(current(service)).toMatchObject({
            text: "and logout",
            revision: 3,
            emptiedAt: 3,
            editedBy: "phone",
            listed: true,
        });
    });

    test("another device wrote something else: it stays whole", async () => {
        const service = await start();
        const known = await save(service, "Fix login");
        await save(service, "Please fix login", { deviceId: "phone" });
        await service.messageTaken("chat", sent("Fix login", known));
        expect(current(service)).toMatchObject({
            text: "Please fix login",
            revision: 3,
            emptiedAt: 0,
        });
    });

    test("only images were sent: another device's text stays as it is", async () => {
        const service = await start();
        const known = await save(service, "");
        await save(service, " Fix login", { deviceId: "phone" });
        await service.messageTaken("chat", sent("", known));
        expect(current(service)).toMatchObject({ text: " Fix login", emptiedAt: 1 });
    });

    test("another device's text is too long to be here: that doesn't count as sent", async () => {
        const service = await start();
        const known = await save(service, "Fix login");
        await save(service, "", { deviceId: "phone", tooLong: true });
        await service.messageTaken("chat", sent("Fix login", known));
        expect(current(service)).toMatchObject({ tooLong: true, revision: 3, emptiedAt: 0 });
    });

    test("the text that is too long to be here is another device's, and the sender knew of it", async () => {
        const service = await start();
        const known = await save(service, "", { tooLong: true });
        const message = sent("ok", known);
        await service.messageTaken("chat", {
            ...message,
            source: { ...message.source, deviceId: "phone" },
        });
        expect(current(service)).toMatchObject({ tooLong: true, revision: 2, emptiedAt: 0 });
    });

    test("its own text was too long to be here", async () => {
        const service = await start();
        const known = await save(service, "", { tooLong: true });
        await service.messageTaken("chat", sent("a very long text", known));
        expect(current(service)).toMatchObject({ tooLong: false, text: "", emptiedAt: 2 });
    });

    test("from an older app: emptied only when the texts are equal", async () => {
        const service = await start();
        const older = (text: string) => ({ text, clientMessageId: "message-1", source: null });
        await service.messageTaken("chat", older("hello"));
        expect(service.list().drafts).toEqual([]);
        const draft = await save(service, "hello\n");
        await service.messageTaken("chat", older("continue"));
        expect(current(service)).toEqual(draft);
        expect(published).toHaveLength(1);
        await service.messageTaken("chat", older("hello"));
        expect(current(service)).toMatchObject({ text: "", revision: 2, emptiedAt: 2 });
        expect(published).toHaveLength(2);
        await service.messageTaken("chat", older(""));
        expect(published).toHaveLength(2);
    });

    test("from an empty draft: published, and an older save doesn't land any more", async () => {
        const service = await start();
        await save(service, "hello");
        const empty = await save(service, "");
        await service.messageTaken("chat", sent("hello", empty));
        expect(published.at(-1)).toMatchObject({ revision: 3, text: "" });
        expect((await service.save(payload("hello", { base: baseOf(empty) }))).status).toBe(
            "stale",
        );
    });

    test("without a draft: one is made for its id, and a late first save is stale", async () => {
        const service = await start();
        await service.messageTaken("chat", sent("hello", null, "late"));
        expect(published).toEqual([current(service)]);
        expect(current(service)).toMatchObject({
            revision: 1,
            emptiedAt: 1,
            text: "",
            editedBy: "mac",
            devices: { mac: { saveId: null, revision: 0, messageId: "message-1" } },
        });
        expect((await service.save(payload("hello", { saveId: "late" }))).status).toBe("stale");
    });

    test("a failed write still tells the apps", async () => {
        const service = await start();
        const draft = await save(service, "hello");
        await rm(dir, { recursive: true, force: true });
        await writeFile(dir, "in the way");
        await expectRejects(service.messageTaken("chat", sent("hello", draft)), /EEXIST|ENOTDIR/);
        expect(published.at(-1)).toMatchObject({ revision: 2, text: "" });
    });
});
