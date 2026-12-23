import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { SessionOwnerRef, SessionRef, WsEvent } from "@taskflow/shared";
import { NotificationStore } from "../../src/services/notification-store";
import { notify } from "../../src/services/notify";
import { RestartResumeFile } from "../../src/services/restart-resume-file";
import type {
    RestartReport,
    RestartResumeEntry,
    RestartResumeList,
} from "../../src/services/restart-resume-file";
import { createRestartResumer } from "../../src/services/restart-resumer";
import type { RestartResumer } from "../../src/services/restart-resumer";
import type { ChatActivity } from "../../src/services/sdk/sdk-session-manager";
import { deferred } from "../deferred";
import { expectRejects } from "../expect-rejects";

const CONTINUE =
    "Taskflow restarted and stopped you partway through. Background commands you had started were stopped too. Check whether your last step finished before repeating it, then continue. If you were waiting for an answer or approval, ask again.";

interface HandOff {
    id: string;
    message: string | null;
    releaseQueue: boolean;
    unread: boolean;
    unreadSince: string | null;
}

let dir: string;
let file: RestartResumeFile;
let store: NotificationStore;
let found: Map<string, { session: SessionRef; owner: SessionOwnerRef }>;
let events: WsEvent[];
/** What the resumers did, in order. */
let log: string[];
let handOffs: HandOff[];
let startedBy: Map<string, string>;
let closing: Set<string>;
let stoppedByOwner: Set<string>;
let queueHeld: Set<string>;
let sendingHeld: boolean;
/** Hold up or fail a resume, by chat. */
let onResume: Map<string, () => Promise<void> | void>;
/** Holds up what comes before `mayHandOff`, by chat. */
let onHandOff: Map<string, () => Promise<void>>;
/** Hold up or fail what comes after `mayHandOff`, by chat. */
let onSend: Map<string, () => Promise<void> | void>;
let resumeArgs: unknown[][];
let mobileRefused: boolean;
let notifyFails: boolean;
/** Holds up the look-ups of a chat. */
let onLookUp: Map<string, () => Promise<void>>;
let onExit: Map<string, () => void>;
let lastBoot: RestartResumer | undefined;
/** Their agent has ended, but the saved session is still there. */
let ended: Set<string>;
let errorLog: ReturnType<typeof spyOn<Console, "error">>;

function addChat(
    id: string,
    owner: SessionOwnerRef = { taskId: "t1" },
    state: SessionRef["state"] = "interrupted",
): void {
    found.set(id, {
        session: {
            id,
            type: "claude",
            mode: "sdk",
            label: `Chat ${id}`,
            createdAt: "2026-12-22T10:00:00.000Z",
            instance: "main",
            state,
        },
        owner,
    });
}

function setState(id: string, state: SessionRef["state"]): void {
    const chat = found.get(id);
    if (chat) chat.session = { ...chat.session, state };
}

function entry(sessionId: string, patch: Partial<RestartResumeList["entries"][number]> = {}) {
    return {
        sessionId,
        label: `Chat ${sessionId}`,
        cutOff: false,
        queueHeld: false,
        queued: false,
        unread: false,
        startedBySessionId: null,
        heldChats: [],
        tried: false,
        ...patch,
    };
}

function report(sessionId: string, kind: RestartReport["kind"]): RestartReport {
    return { sessionId, label: `Chat ${sessionId}`, owner: { taskId: "t1" }, kind };
}

async function saveList(
    entries: RestartResumeList["entries"],
    reports: RestartReport[] = [],
    id = "list",
): Promise<void> {
    await file.writePending({ id, entries, reports });
    file.activatePending();
}

/** A backend that has just started: the one before is gone, and its chats were interrupted. */
async function boot(): Promise<RestartResumer> {
    void lastBoot?.pause();
    for (const id of found.keys()) setState(id, "interrupted");
    queueHeld = new Set();
    const resumer = createRestartResumer({
        file,
        sessions: {
            findSession: async (id) => {
                await onLookUp.get(id)?.();
                return found.get(id) ?? null;
            },
            assertResumableFromMobile: async () => {
                if (mobileRefused) throw new Error("Session is not accessible from mobile");
            },
            resumeSession: async (...args) => {
                const [id] = args;
                log.push(`resume ${id}`);
                resumeArgs.push(args);
                await onResume.get(id)?.();
                setState(id, "live");
                queueHeld.add(id);
                onExit.set(id, () => args[4]?.onSessionExited?.(id, 1));
                log.push(`live ${id}`);
                return id;
            },
        },
        chats: {
            isClosing: (id) => closing.has(id),
            restoreStartedBy: (id, by) => startedBy.set(id, by),
            stopWaitingToContinue: (id) => log.push(`let go ${id}`),
            listActivity: () =>
                [...found.keys()]
                    .filter((id) => !ended.has(id))
                    .map((sessionId): ChatActivity => ({
                        sessionId,
                        state: null,
                        since: null,
                        turnActive: false,
                        sendUnconfirmed: false,
                        hasTurns: true,
                        queueHeld: queueHeld.has(sessionId),
                        queued: false,
                        unread: false,
                        unreadSince: null,
                        newerActivity: false,
                        stopped: stoppedByOwner.has(sessionId),
                        turnFailed: false,
                        background: { commands: 0, other: 0 },
                    })),
            continueAfterRestart: async (id, { mayHandOff, ...opts }) => {
                await onHandOff.get(id)?.();
                if (found.get(id)?.session.state !== "live") {
                    throw new Error(`SDK session is not running: ${id}`);
                }
                if (sendingHeld || !mayHandOff()) return "paused";
                log.push(`hand off ${id}`);
                handOffs.push({ id, ...opts });
                if (opts.releaseQueue) queueHeld.delete(id);
                await onSend.get(id)?.();
                return "done";
            },
        },
        projectIdOfTask: async () => "p1",
        handOffTimeoutMs: 50,
        notify: async (notification) => {
            if (notifyFails) throw new Error("EACCES");
            await notify(store, (event) => events.push(event), notification);
        },
    });
    lastBoot = resumer;
    await resumer.load();
    return resumer;
}

const messages = async () => (await store.list()).map((n) => n.message);
const handedOff = () => handOffs.map(({ id }) => id);

async function until(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("It didn't happen");
        await Bun.sleep(1);
    }
}

/** Ends an agent by itself, which takes its session along. */
function endAgent(id: string): void {
    found.delete(id);
    onExit.get(id)?.();
}

/** What the coordinator saves when the next restart wins. */
async function commitNext(resumer: RestartResumer): Promise<void> {
    await saveList(
        resumer.unfinishedEntries().map((e: RestartResumeEntry) => ({ ...e, tried: false })),
        resumer.openReports(),
        "next",
    );
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "restart-resumer-"));
    file = new RestartResumeFile(join(dir, "restart-resume.json"));
    store = new NotificationStore(join(dir, "notifications.json"));
    found = new Map();
    events = [];
    log = [];
    handOffs = [];
    startedBy = new Map();
    closing = new Set();
    stoppedByOwner = new Set();
    queueHeld = new Set();
    sendingHeld = false;
    onResume = new Map();
    ended = new Set();
    onExit = new Map();
    onHandOff = new Map();
    onSend = new Map();
    resumeArgs = [];
    mobileRefused = false;
    notifyFails = false;
    onLookUp = new Map();
    errorLog = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    void lastBoot?.pause();
    lastBoot = undefined;
    errorLog.mockRestore();
    await rm(dir, { recursive: true, force: true });
});

describe("a normal start", () => {
    it("does nothing without a list", async () => {
        addChat("a");
        const resumer = await boot();
        await resumer.start();
        expect(log).toEqual([]);
        expect(resumer.resumeNow("a")).toBeNull();
    });

    it("resumes cut-off chats first, then those with a queue, then the rest", async () => {
        for (const id of ["idle", "queued", "cut", "parent"]) addChat(id);
        await saveList([
            entry("parent", { cutOff: true, heldChats: ["idle"] }),
            entry("idle"),
            entry("queued", { queued: true }),
            entry("cut", { cutOff: true }),
        ]);
        await (await boot()).start();
        expect(log.filter((line) => line.startsWith("resume"))).toEqual([
            "resume cut",
            "resume queued",
            "resume idle",
            "resume parent",
        ]);
        expect(await file.read()).toBeNull();
        expect(await store.list()).toEqual([]);
    });

    it("resumes at most five at a time", async () => {
        const gate = deferred();
        const ids = Array.from({ length: 8 }, (_, i) => `c${i}`);
        for (const id of ids) {
            addChat(id);
            onResume.set(id, () => gate.promise);
        }
        await saveList(ids.map((id) => entry(id)));
        const done = (await boot()).start();
        await until(() => log.length >= 5);
        await Bun.sleep(20);
        expect(log).toHaveLength(5);
        gate.resolve();
        await done;
        expect(handedOff().sort()).toEqual(ids);
    });

    it("hands over the message, the queue, the unread mark and the parent", async () => {
        for (const id of ["cut", "held", "plain"]) addChat(id);
        await saveList([
            entry("cut", { cutOff: true, unread: true, unreadSince: "2026-12-23T10:00:00.000Z" }),
            entry("held", { queueHeld: true, startedBySessionId: "cut" }),
            entry("plain"),
        ]);
        await (await boot()).start();
        expect(handOffs).toEqual([
            {
                id: "cut",
                message: CONTINUE,
                releaseQueue: true,
                unread: true,
                unreadSince: "2026-12-23T10:00:00.000Z",
            },
            // Entries saved by a version without the time have none.
            { id: "held", message: null, releaseQueue: false, unread: false, unreadSince: null },
            { id: "plain", message: null, releaseQueue: true, unread: false, unreadSince: null },
        ]);
        expect([...startedBy]).toEqual([["held", "cut"]]);
        expect(resumeArgs[0]?.at(-1)).toMatchObject({ startTimeoutMs: 60_000, continues: true });
    });

    it("marks a chat as tried in the file before its resume, and takes it off after all steps", async () => {
        addChat("a");
        addChat("b");
        await saveList([entry("a"), entry("b")]);
        const tried: unknown[] = [];
        const read = async (id: string) => {
            const saved = (await file.read())?.entries.find((e) => e.sessionId === id);
            tried.push(saved?.tried);
        };
        const last = deferred();
        onResume.set("a", () => read("a"));
        onSend.set("a", () => read("a"));
        onResume.set("b", () => last.promise);
        const done = (await boot()).start();
        await until(() => handedOff().includes("a") && tried.length === 2);
        await Bun.sleep(20);
        expect(tried).toEqual([true, true]);
        expect((await file.read())?.entries.map((e) => e.sessionId)).toEqual(["b"]);
        last.resolve();
        await done;
        expect(await file.read()).toBeNull();
    });
});

describe("chats that started others", () => {
    it("tells the parent, after they were resumed, which of them run", async () => {
        for (const id of ["parent", "runs", "waits", "fails", "closed"]) addChat(id);
        found.delete("closed");
        const slow = deferred();
        onResume.set("runs", () => slow.promise);
        onResume.set("fails", () => Promise.reject(new Error("no")));
        await saveList([
            entry("parent", { heldChats: ["runs", "waits", "fails", "closed"] }),
            entry("runs"),
            entry("waits", { queueHeld: true }),
            entry("fails"),
            entry("closed"),
        ]);
        const done = (await boot()).start();
        await until(() => log.includes("live parent"));
        await Bun.sleep(10);
        expect(handedOff()).not.toContain("parent");
        slow.resolve();
        await done;
        expect(handOffs.at(-1)).toMatchObject({
            id: "parent",
            message:
                "Taskflow has restarted. The chats you started are running now: Chat runs. These didn't start: Chat fails. Waiting for the owner: Chat waits.",
        });
    });

    it("tells the parent what is true by then, not what was at the hand-off", async () => {
        for (const id of ["parent", "first", "stopped", "ended", "second"]) addChat(id);
        const slow = deferred();
        onResume.set("second", () => slow.promise);
        await saveList([
            entry("parent", { heldChats: ["first", "stopped", "ended", "second"] }),
            entry("first", { queueHeld: true }),
            entry("stopped"),
            entry("ended"),
            entry("second"),
        ]);
        // Its agent ends before the hand-off.
        onResume.set("ended", () => void setTimeout(() => endAgent("ended")));
        onHandOff.set("ended", () => Bun.sleep(20));
        const done = (await boot()).start();
        await until(() => handedOff().includes("first") && handedOff().includes("stopped"));
        await until(() => !found.has("ended"));
        // The owner releases one and stops the other.
        queueHeld.delete("first");
        queueHeld.add("stopped");
        slow.resolve();
        await done;
        expect(handOffs.at(-1)?.message).toBe(
            "Taskflow has restarted. The chats you started are running now: Chat first, Chat second. These didn't start: Chat ended. Waiting for the owner: Chat stopped.",
        );
    });

    it("tells the parent about a child whose agent has just ended, also after another restart", async () => {
        addChat("parent");
        addChat("child");
        await saveList([entry("parent", { heldChats: ["child"] }), entry("child")]);
        sendingHeld = true;
        const resumer = await boot();
        const done = resumer.start();
        await until(() => log.includes("live child") && log.includes("live parent"));
        await Bun.sleep(5);
        const saved = found.get("child");
        endAgent("child");
        if (saved) found.set("child", saved);
        ended.add("child");
        await commitNext(resumer);
        sendingHeld = false;
        resumer.unpause();
        await done;
        const message = "Taskflow has restarted. These didn't start: Chat child.";
        expect(handOffs).toMatchObject([{ id: "parent", message }]);

        found.delete("child");
        await (await boot()).start();
        expect(handOffs).toMatchObject([
            { id: "parent", message },
            { id: "parent", message },
        ]);
    });

    it("adds it to the continue message, and leaves it out when they were all closed", async () => {
        for (const id of ["both", "alone", "child"]) addChat(id);
        await saveList([
            entry("both", { cutOff: true, heldChats: ["child"] }),
            entry("alone", { heldChats: ["gone"] }),
            entry("child"),
        ]);
        await (await boot()).start();
        const message = (id: string) => handOffs.find((h) => h.id === id)?.message;
        expect(message("both")).toBe(
            `${CONTINUE}\n\nTaskflow has restarted. The chats you started are running now: Chat child.`,
        );
        expect(message("alone")).toBeNull();
    });
});

describe("chats that don't come back", () => {
    it("resumes the others and tells a client once", async () => {
        addChat("a", { master: true });
        addChat("b");
        onResume.set("a", () => Promise.reject(new Error("no")));
        await saveList([entry("a"), entry("b")]);
        await (await boot()).start();
        expect(handedOff()).toEqual(["b"]);
        expect(events).toHaveLength(1);
        expect(await store.list()).toMatchObject([
            {
                id: "restart-list",
                projectId: "",
                sessionId: "a",
                message: "Couldn't resume 1 chat after the restart: Chat a.",
            },
        ]);
        expect(await file.read()).toBeNull();
    });

    it("names all of them in one notification, also those to check", async () => {
        for (const id of ["a", "b", "c"]) {
            addChat(id);
            onResume.set(id, () => Promise.reject(new Error("no")));
        }
        await saveList([entry("a"), entry("b")], [report("c", "check-message")]);
        await (await boot()).start();
        expect(await messages()).toEqual([
            "Couldn't resume 2 chats after the restart: Chat a, Chat b. Check whether the last message arrived in: Chat c.",
        ]);
        expect((await store.list())[0]).toMatchObject({
            projectId: "p1",
            taskId: "t1",
            sessionId: "a",
        });
    });

    it("skips chats that were closed, whenever that happens", async () => {
        for (const id of ["before", "resuming", "sending", "live"]) addChat(id);
        await saveList(["before", "resuming", "sending", "live"].map((id) => entry(id)));
        const resumer = await boot();
        found.delete("before");
        setState("live", "live");
        onResume.set("resuming", () => {
            found.delete("resuming");
            throw new Error("Session launch was cancelled");
        });
        onSend.set("sending", () => {
            closing.add("sending");
            throw new Error("closed");
        });
        await resumer.start();
        expect(log.filter((line) => line.startsWith("resume")).sort()).toEqual([
            "resume resuming",
            "resume sending",
        ]);
        expect(await store.list()).toEqual([]);
        expect(await file.read()).toBeNull();
    });

    it("says nothing about a chat that is closed while its failure is dealt with", async () => {
        for (const id of ["looking", "paused"]) addChat(id);
        await saveList([entry("looking"), entry("paused")]);
        const resumer = await boot();
        onResume.set("looking", () => {
            onLookUp.set("looking", async () => void closing.add("looking"));
            throw new Error("no");
        });
        const gate = deferred();
        onResume.set("paused", () => gate.promise);
        const done = resumer.start();
        await until(() => log.length === 2);
        await Bun.sleep(5);
        void resumer.pause();
        gate.reject(new Error("no"));
        await Bun.sleep(5);
        found.delete("paused");
        resumer.unpause();
        await done;
        expect(await store.list()).toEqual([]);
    });

    it("reports an agent that ends while it takes the message", async () => {
        addChat("a");
        onSend.set("a", () => {
            found.delete("a");
            throw new Error("exited");
        });
        await saveList([entry("a", { cutOff: true })]);
        await (await boot()).start();
        expect(await messages()).toEqual(["Couldn't resume 1 chat after the restart: Chat a."]);
    });

    it("reports an agent that ends by itself before the hand-off, also to the next restart", async () => {
        addChat("a", { projectId: "p2" });
        await saveList([entry("a", { cutOff: true })]);
        sendingHeld = true;
        const resumer = await boot();
        const done = resumer.start();
        await until(() => log.includes("live a"));
        await Bun.sleep(5);
        endAgent("a");
        expect(resumer.unfinishedEntries()).toEqual([]);
        expect(resumer.openReports()).toEqual([
            { sessionId: "a", label: "Chat a", owner: { projectId: "p2" }, kind: "not-resumed" },
        ]);
        resumer.unpause();
        await done;
        expect(await store.list()).toMatchObject([
            {
                projectId: "p2",
                message: "Couldn't resume 1 chat after the restart: Chat a.",
            },
        ]);
    });

    it("lets a chat go on when it fails before the chat was asked to", async () => {
        addChat("parent");
        addChat("child", undefined, "live");
        await saveList([entry("parent", { heldChats: ["child"] })]);
        const resumer = await boot();
        onLookUp.set("child", () => Promise.reject(new Error("EIO")));
        await resumer.start();
        expect(handOffs).toEqual([]);
        expect(log).toContain("let go parent");
    });

    it("doesn't wait forever for an agent that never answers its message", async () => {
        for (const id of ["stuck", "fails", "parent"]) addChat(id);
        onSend.set("stuck", () => new Promise(() => {}));
        onResume.set("fails", () => Promise.reject(new Error("no")));
        await saveList([
            entry("stuck", { cutOff: true }),
            entry("fails"),
            entry("parent", { heldChats: ["stuck"] }),
        ]);
        const resumer = await boot();
        expect(resumer.isRunning()).toBe(true);
        await resumer.start();
        expect(resumer.isRunning()).toBe(false);
        expect(handedOff()).toEqual(["stuck", "parent"]);
        expect(await messages()).toEqual(["Couldn't resume 1 chat after the restart: Chat fails."]);
        await resumer.pause();
    });

    it("names a chat whose agent refuses its message late, unless it was ended on purpose", async () => {
        const answers = new Map(
            ["refuses", "closed", "stopped", "restarted"].map((id) => [id, deferred()]),
        );
        for (const [id, answer] of answers) {
            addChat(id);
            onSend.set(id, () => answer.promise);
        }
        await saveList([...answers.keys()].map((id) => entry(id, { cutOff: true })));
        const resumer = await boot();
        await resumer.start();
        expect(await store.list()).toEqual([]);
        const refuse = async (id: string) => {
            answers.get(id)?.reject(new Error("no"));
            await Bun.sleep(20);
        };
        closing.add("closed");
        await refuse("closed");
        stoppedByOwner.add("stopped");
        await refuse("stopped");
        expect(await store.list()).toEqual([]);
        await refuse("refuses");
        expect(await store.list()).toMatchObject([
            {
                projectId: "p1",
                taskId: "t1",
                sessionId: "refuses",
                message: "Couldn't resume 1 chat after the restart: Chat refuses.",
            },
        ]);
        await resumer.pause();
        await refuse("restarted");
        expect(await store.list()).toHaveLength(1);
    });

    it("is running until the report is saved", async () => {
        addChat("a");
        onResume.set("a", () => Promise.reject(new Error("no")));
        await saveList([entry("a")]);
        const resumer = await boot();
        const saving = deferred();
        const create = store.create.bind(store);
        store.create = async (...args) => {
            await saving.promise;
            return create(...args);
        };
        const done = resumer.start();
        await until(() => resumer.unfinishedEntries().length === 0);
        await Bun.sleep(10);
        expect(resumer.isRunning()).toBe(true);
        saving.resolve();
        await done;
        expect(resumer.isRunning()).toBe(false);
    });

    it("tries nothing more once the file can't be saved", async () => {
        const ids = ["a", "b", "c", "d", "e", "f", "g"];
        for (const id of ids) addChat(id);
        await saveList(ids.map((id) => entry(id)));
        const resumer = await boot();
        file.update = () => Promise.reject(new Error("ENOSPC"));
        await resumer.start();
        expect(log).toEqual([]);
        expect(resumer.resumeNow("g")).toBeNull();
        expect((await messages())[0]).toStartWith("Couldn't resume 7 chats");
    });

    it("keeps the list when the notification can't be saved", async () => {
        addChat("a");
        onResume.set("a", () => Promise.reject(new Error("no")));
        await saveList([entry("a")]);
        notifyFails = true;
        await (await boot()).start();
        expect(await file.read()).toMatchObject({ entries: [], reports: [{ sessionId: "a" }] });
        notifyFails = false;
        await (await boot()).start();
        expect(await messages()).toHaveLength(1);
        expect(await file.read()).toBeNull();
    });
});

describe("after a crash", () => {
    it("doesn't try a chat again that was being resumed, and names it", async () => {
        addChat("a");
        addChat("b");
        onResume.set("a", () => new Promise(() => {}));
        onResume.set("b", () => new Promise(() => {}));
        await saveList([entry("a"), entry("b")]);
        void (await boot()).start();
        await until(() => log.length === 2);
        // The rest was still waiting.
        await file.update("list", (list) => ({ ...list, entries: [...list.entries, entry("c")] }));
        addChat("c");
        log = [];
        await (await boot()).start();
        expect(log).toEqual(["resume c", "live c", "hand off c"]);
        expect(await messages()).toEqual([
            "Couldn't resume 2 chats after the restart: Chat a, Chat b.",
        ]);
    });

    it("names an earlier failure once, also when it crashes again before the list is gone", async () => {
        addChat("a");
        addChat("b");
        onResume.set("a", () => Promise.reject(new Error("no")));
        onResume.set("b", () => new Promise(() => {}));
        await saveList([entry("a"), entry("b")]);
        const first = await boot();
        void first.start();
        await until(() => first.openReports().length === 1);
        await Bun.sleep(20);

        const removeList = file.removeList.bind(file);
        file.removeList = () => new Promise(() => {});
        void (await boot()).start();
        while ((await store.list()).length === 0) await Bun.sleep(1);
        file.removeList = removeList;
        await (await boot()).start();

        expect(await messages()).toEqual([
            "Couldn't resume 2 chats after the restart: Chat a, Chat b.",
        ]);
        expect(events).toHaveLength(1);
        expect(await file.read()).toBeNull();
    });

    it("still asks to check a message when its chat was resumed and Taskflow crashed", async () => {
        addChat("a");
        onSend.set("a", () => new Promise(() => {}));
        await saveList([entry("a")], [report("a", "check-message")]);
        void (await boot()).start();
        await until(() => handedOff().length === 1);
        await (await boot()).start();
        expect(await messages()).toEqual([
            "Couldn't resume 1 chat after the restart: Chat a. Check whether the last message arrived in: Chat a.",
        ]);
    });
});

describe("a second planned restart", () => {
    /** One chat at each point: resuming, before the hand-off, handed off, waiting. */
    async function pauseMidway() {
        const all = ["resuming", "before", "done", "x", "y", "z", "waiting"];
        for (const id of all) addChat(id);
        const gate = deferred();
        for (const id of ["resuming", "x", "y", "z"]) onResume.set(id, () => gate.promise);
        await saveList(
            all.map((id) => entry(id, { cutOff: true, unread: id === "before" })),
            [report("done", "check-message")],
        );
        const resumer = await boot();
        const pausing = deferred();
        // `done` is handed off, then the pause comes while `before` is on its way.
        onResume.set("before", async () => {
            await until(() => handedOff().includes("done"));
            await pausing.promise;
        });
        const done = resumer.start();
        await until(() => handedOff().includes("done") && log.includes("resume before"));
        await Bun.sleep(20);
        const paused = resumer.pause();
        pausing.resolve();
        await until(() => log.includes("live before"));
        return { resumer, gate, done, paused };
    }

    it("carries over what wasn't handed off", async () => {
        const { resumer, gate, paused } = await pauseMidway();
        let settled = false;
        void paused.then(() => (settled = true));
        await Bun.sleep(10);
        expect(settled).toBe(false);
        const carried = resumer.unfinishedEntries();
        const ids = carried.map((e) => e.sessionId).sort();
        expect(ids).toEqual(["before", "resuming", "waiting", "x", "y", "z"]);
        expect(carried.find((e) => e.sessionId === "before")).toEqual({
            sessionId: "before",
            label: "Chat before",
            cutOff: true,
            queueHeld: false,
            queued: false,
            unread: true,
            startedBySessionId: null,
            heldChats: [],
        });
        gate.resolve();
        await paused;
        expect(resumer.unfinishedEntries()).toHaveLength(6);
        expect(handedOff()).toEqual(["done"]);

        await commitNext(resumer);
        onResume.clear();
        await (await boot()).start();
        expect(handedOff().sort()).toEqual([
            "before",
            "done",
            "resuming",
            "waiting",
            "x",
            "y",
            "z",
        ]);
        expect(await messages()).toEqual(["Check whether the last message arrived in: Chat done."]);
    });

    it("goes on when it is undone, and each chat gets its message once", async () => {
        const { resumer, gate, done } = await pauseMidway();
        gate.resolve();
        await Bun.sleep(10);
        resumer.unpause();
        await done;
        expect(handedOff().sort()).toEqual([
            "before",
            "done",
            "resuming",
            "waiting",
            "x",
            "y",
            "z",
        ]);
        expect(resumer.unfinishedEntries()).toEqual([]);
    });

    it("gives a chat whose resume failed under it another try", async () => {
        addChat("a");
        const gate = deferred();
        onResume.set("a", () => gate.promise);
        await saveList([entry("a")], [report("a", "check-message")]);
        const resumer = await boot();
        void resumer.start();
        await until(() => log.length === 1);
        const paused = resumer.pause();
        gate.reject(new Error("Session launch was cancelled"));
        await paused;
        await Bun.sleep(5);
        expect(resumer.unfinishedEntries()).toHaveLength(1);
        expect(resumer.openReports()).toEqual([report("a", "check-message")]);

        await commitNext(resumer);
        onResume.clear();
        await (await boot()).start();
        expect(handedOff()).toEqual(["a"]);
        expect(await messages()).toEqual(["Check whether the last message arrived in: Chat a."]);
    });

    it("carries over a chat whose failure was still being looked up", async () => {
        addChat("a");
        const reading = deferred();
        let looking = false;
        onResume.set("a", () => {
            onLookUp.set("a", () => {
                looking = true;
                return reading.promise;
            });
            throw new Error("no");
        });
        await saveList([entry("a")]);
        const resumer = await boot();
        void resumer.start();
        await until(() => looking);
        await resumer.pause();
        reading.resolve();
        await Bun.sleep(5);
        expect(resumer.unfinishedEntries()).toHaveLength(1);
        expect(resumer.openReports()).toEqual([]);
    });

    it("starts no agent once it is paused, also when the chat was being looked up", async () => {
        addChat("a");
        await saveList([entry("a")]);
        const resumer = await boot();
        const reading = deferred();
        let looking = false;
        onLookUp.set("a", () => {
            looking = true;
            return reading.promise;
        });
        const done = resumer.start();
        await until(() => looking);
        const paused = resumer.pause();
        reading.resolve();
        await paused;
        await Bun.sleep(5);
        expect(log).toEqual([]);
        resumer.unpause();
        await done;
        expect(handedOff()).toEqual(["a"]);
    });

    it("waits while sending is held, without a pause", async () => {
        addChat("a");
        await saveList([entry("a", { cutOff: true })]);
        sendingHeld = true;
        const resumer = await boot();
        const done = resumer.start();
        await until(() => log.includes("live a"));
        await Bun.sleep(10);
        // A commit that is undone while the wait goes on.
        await resumer.pause();
        resumer.unpause();
        await Bun.sleep(10);
        expect(handOffs).toEqual([]);
        expect(resumer.unfinishedEntries()).toHaveLength(1);
        sendingHeld = false;
        resumer.unpause();
        await done;
        expect(handOffs).toHaveLength(1);
    });

    it("tries nothing and reports nothing when it is paused for good", async () => {
        addChat("a");
        onResume.set("a", () => Promise.reject(new Error("shutting down")));
        await saveList([entry("a")]);
        const resumer = await boot();
        void resumer.start();
        await resumer.pause();
        await Bun.sleep(20);
        expect(await store.list()).toEqual([]);
        expect(resumer.unfinishedEntries()).toHaveLength(1);
    });
});

describe("a Resume by the owner", () => {
    it("goes by the list, before `start` too, and isn't repeated by it", async () => {
        addChat("a");
        await saveList([entry("a", { cutOff: true, queueHeld: true })]);
        const resumer = await boot();
        expect(await resumer.resumeNow("a", 80, 24)).toBe("a");
        expect(resumeArgs[0]?.slice(0, 3)).toEqual(["a", 80, 24]);
        await resumer.start();
        expect(handOffs).toEqual([
            { id: "a", message: CONTINUE, releaseQueue: false, unread: false, unreadSince: null },
        ]);
        expect(log.filter((line) => line.startsWith("resume"))).toHaveLength(1);
        expect(resumer.resumeNow("a")).toBeNull();
    });

    it("asked for by another chat links that chat's phones", async () => {
        addChat("a");
        await saveList([entry("a")]);
        const resumer = await boot();
        await resumer.resumeNow("a", undefined, undefined, undefined, "asking");
        expect(resumeArgs[0]?.at(-1)).toMatchObject({ startedBySessionId: "asking" });
        expect([...startedBy]).toEqual([]);
    });

    it("joins a resume that is under way", async () => {
        addChat("a");
        const gate = deferred();
        onResume.set("a", () => gate.promise);
        await saveList([entry("a")]);
        const resumer = await boot();
        const done = resumer.start();
        await until(() => log.length === 1);
        const joined = resumer.resumeNow("a");
        gate.resolve();
        expect(await joined).toBe("a");
        await done;
        expect(log.filter((line) => line.startsWith("resume"))).toHaveLength(1);
    });

    it("doesn't wait for the hand-off, which a restart may hold up", async () => {
        addChat("a");
        await saveList([entry("a")]);
        sendingHeld = true;
        const resumer = await boot();
        expect(await resumer.resumeNow("a")).toBe("a");
        expect(handOffs).toEqual([]);
    });

    it("fails like any resume, and is reported", async () => {
        addChat("a");
        onResume.set("a", () => Promise.reject(new Error("no login")));
        await saveList([entry("a")]);
        const resumer = await boot();
        await expectRejects(resumer.resumeNow("a") ?? Promise.resolve(), "no login");
        await resumer.start();
        expect(await messages()).toEqual(["Couldn't resume 1 chat after the restart: Chat a."]);
    });

    it("from a phone that may not do it leaves the chat its try", async () => {
        addChat("a");
        await saveList([entry("a")]);
        const resumer = await boot();
        mobileRefused = true;
        const ctx = { clientId: "c", principal: "mobile" as const, mobileSessionId: "m" };
        await expectRejects(
            resumer.resumeNow("a", undefined, undefined, ctx) ?? Promise.resolve(),
            "not accessible from mobile",
        );
        expect(log).toEqual([]);
        await resumer.start();
        expect(handedOff()).toEqual(["a"]);
    });
});
