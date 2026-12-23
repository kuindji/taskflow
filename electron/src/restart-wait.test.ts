import { describe, expect, test } from "bun:test";
import type {
    RestartBlocker,
    RestartView,
    RestartWaitStatus,
    UnsavedReport,
} from "@taskflow/shared";
import { createRestartWait, type RestartWaitDeps } from "./restart-wait";

type Action = "wait" | "status" | "cancel" | "commit";
interface BackendRequest {
    action: Action;
    waitId?: string;
    force?: boolean;
    withoutList?: boolean;
}
/** `hang` never answers, `down` fails at once. */
type Reply = { http?: number; body: unknown } | "hang" | "down";

const NOTHING_UNSAVED: UnsavedReport = { revision: 0, items: [] };
const COMMITTED: Reply = { body: { outcome: "committed" } };
const CANCELLED: Reply = { body: { outcome: "cancelled" } };
const SAVE_FAILED: Reply = { http: 500, body: { outcome: "save-failed", message: "disk full" } };

function unsaved(revision: number): UnsavedReport {
    return { revision, items: [{ id: "file:notes.md", label: "notes.md" }] };
}

const WORKING: RestartBlocker = {
    kind: "chat",
    sessionId: "s1",
    label: "Fix login",
    owner: {},
    state: "working",
    since: null,
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((yes) => (resolve = yes));
    return { promise, resolve };
}

function setup(overrides: Partial<RestartWaitDeps> = {}) {
    let time = 1_000_000;
    let timers: { at: number; run: () => void }[] = [];
    const requests: BackendRequest[] = [];
    /** What happened to the app and its window, in order. */
    const events: string[] = [];
    const views: RestartView[] = [];
    const f = {
        blockers: [] as RestartBlocker[],
        exited: false,
        canInstall: true,
        lastKeyPressAt: 0,
        replies: {} as Partial<Record<Action, (request: BackendRequest) => Reply | Promise<Reply>>>,
    };
    const status = (): RestartWaitStatus => ({
        waiting: true,
        totalChats: 3,
        blockers: f.blockers,
        terminals: 0,
        devServers: 0,
    });
    const defaults: Record<Action, () => Reply> = {
        wait: () => ({ body: status() }),
        status: () => ({ body: status() }),
        cancel: () => CANCELLED,
        commit: () => COMMITTED,
    };
    const wait = createRestartWait({
        fetchBackend: async (path, init) => {
            expect(path).toBe("/api/system/restart");
            const request = (
                init?.body ? JSON.parse(init.body as string) : { action: "status" }
            ) as BackendRequest;
            requests.push(request);
            const reply = await (f.replies[request.action] ?? defaults[request.action])(request);
            if (reply === "down" || f.exited) throw new Error("connection refused");
            if (reply === "hang") {
                return new Promise<Response>((_, reject) => {
                    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
                });
            }
            return Response.json(reply.body, { status: reply.http ?? 200 });
        },
        freezeWindow: async () => {
            events.push("freeze");
            return NOTHING_UNSAVED;
        },
        releaseWindow: () => events.push("release"),
        stopBackend: async () => {
            events.push("stop");
            f.exited = true;
            return true;
        },
        backendExited: () => f.exited,
        canInstall: () => f.canInstall,
        install: () => {
            events.push("install");
            return true;
        },
        relaunch: (opts) =>
            events.push(opts?.installFailed ? "relaunch: install failed" : "relaunch"),
        confirmUnresponsive: async () => {
            events.push("ask");
            return true;
        },
        publish: (view) => views.push(view),
        lastKeyPressAt: () => f.lastKeyPressAt,
        now: () => time,
        schedule: (run, ms) => {
            const timer = { at: time + ms, run };
            timers.push(timer);
            return () => {
                timers = timers.filter((other) => other !== timer);
            };
        },
        ...overrides,
    });
    async function settle(): Promise<void> {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    }
    async function advance(ms: number): Promise<void> {
        await settle();
        const end = time + ms;
        for (;;) {
            const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            time = Math.max(time, next.at);
            timers = timers.filter((t) => t !== next);
            next.run();
            await settle();
        }
        time = end;
    }
    return Object.assign(f, {
        wait,
        requests,
        events,
        views,
        settle,
        advance,
        sent: (action: Action) => requests.filter((r) => r.action === action),
        phase: () => wait.getView().phase,
        now: () => time,
        reply(action: Action, ...replies: Reply[]) {
            const left = [...replies];
            f.replies[action] = () => (left.length > 1 ? left.shift() : left[0]) ?? "hang";
        },
        /** Starts a wait that a working chat holds. */
        async waitForChat(reason: "update" | "restart" = "update") {
            f.blockers = [WORKING];
            void wait.begin(reason);
            await settle();
            expect(wait.getView().phase).toBe("waiting");
        },
        /** Starts a wait and forces it once it waits. */
        async forced(opts = { confirmedRevision: null as number | null, withoutList: false }) {
            await this.waitForChat();
            void wait.force(opts);
            await settle();
        },
    });
}

const FORCE = { confirmedRevision: null, withoutList: false };

describe("waiting", () => {
    test("nothing unfinished: an update installs at once, after the backend has stopped", async () => {
        const f = setup();
        void f.wait.begin("update");
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "install"]);
        expect(f.sent("commit")).toEqual([
            { action: "commit", waitId: f.requests[0]?.waitId, force: false, withoutList: false },
        ]);
        expect(f.phase()).toBe("restarting");
    });

    test("a restart relaunches", async () => {
        const f = setup({ canInstall: () => false });
        void f.wait.begin("restart");
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "relaunch"]);
    });

    test("a restart installs an update that got ready meanwhile", async () => {
        const f = setup();
        void f.wait.begin("restart");
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("an update that isn't ready starts no wait", async () => {
        const f = setup();
        f.canInstall = false;
        await f.wait.begin("update");
        expect(f.requests).toEqual([]);
        expect(f.phase()).toBe("idle");
    });

    test("polls every second and publishes what it waits for", async () => {
        const f = setup();
        await f.waitForChat();
        expect(f.wait.getView()).toMatchObject({
            reason: "update",
            status: { totalChats: 3, blockers: [WORKING] },
        });
        await f.advance(3_000);
        expect(f.requests.map((r) => r.action)).toEqual(["wait", "status", "status", "status"]);
        expect(f.events).toEqual([]);
        expect(f.views.at(-1)?.status?.blockers).toEqual([WORKING]);
        f.blockers = [];
        await f.advance(1_000);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("a second begin while waiting does nothing", async () => {
        const f = setup();
        await f.waitForChat();
        await f.wait.begin("restart");
        expect(f.requests).toHaveLength(1);
        expect(f.wait.getView().reason).toBe("update");
    });

    test("holds for 10 seconds after a key press", async () => {
        const f = setup();
        await f.waitForChat();
        f.lastKeyPressAt = f.now();
        f.blockers = [];
        await f.advance(9_000);
        expect(f.events).toEqual([]);
        await f.advance(1_000);
        expect(f.events).toContain("install");
    });

    test("a key press doesn't hold a restart that had nothing to wait for", async () => {
        const f = setup();
        f.lastKeyPressAt = f.now();
        void f.wait.begin("update");
        await f.settle();
        expect(f.events).toContain("install");
    });

    test("a key press holds a restart that began with unsaved work", async () => {
        const f = setup();
        f.lastKeyPressAt = f.now();
        f.wait.setUnsaved(unsaved(1));
        void f.wait.begin("update");
        await f.settle();
        f.wait.setUnsaved({ revision: 2, items: [] });
        await f.advance(9_000);
        expect(f.events).toEqual([]);
        await f.advance(1_000);
        expect(f.events).toContain("install");
    });

    test("unsaved work that appears after the last chat finished holds it", async () => {
        const f = setup();
        await f.waitForChat();
        f.wait.setUnsaved(unsaved(1));
        f.blockers = [];
        await f.advance(5_000);
        expect(f.events).toEqual([]);
        expect(f.wait.getView().unsaved).toEqual(unsaved(1));
        f.wait.setUnsaved({ revision: 2, items: [] });
        await f.advance(1_000);
        expect(f.events).toContain("install");
    });

    test("three failed polls in a row make the backend unreachable, one good one ends it", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("status", "down");
        await f.advance(2_000);
        expect(f.wait.getView().backendUnreachable).toBe(false);
        await f.advance(1_000);
        expect(f.wait.getView().backendUnreachable).toBe(true);
        delete f.replies.status;
        await f.advance(1_000);
        expect(f.wait.getView().backendUnreachable).toBe(false);
    });

    test("a poll that hangs is given up after 2 seconds", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("status", "hang");
        // 1 s before each poll and 2 s for it.
        await f.advance(8_999);
        expect(f.wait.getView().backendUnreachable).toBe(false);
        await f.advance(1);
        expect(f.wait.getView().backendUnreachable).toBe(true);
    });

    test("a wait the backend refuses, as while the data folder moves, is asked for again", async () => {
        const f = setup();
        f.blockers = [WORKING];
        f.reply(
            "wait",
            { http: 503, body: { error: "moving" } },
            {
                body: {
                    waiting: true,
                    totalChats: 1,
                    blockers: [WORKING],
                    terminals: 0,
                    devServers: 0,
                },
            },
        );
        void f.wait.begin("update");
        await f.advance(2_000);
        expect(f.requests.map((r) => r.action)).toEqual(["wait", "wait", "status"]);
        expect(f.requests[1]?.waitId).toBe(f.requests[0]?.waitId);
    });

    test("a wait the backend has lost starts again under a new id", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("status", {
            body: { waiting: false, totalChats: 1, blockers: [], terminals: 0, devServers: 0 },
        });
        await f.advance(1_000);
        expect(f.events).toEqual([]);
        await f.advance(1_000);
        const [first, second] = f.sent("wait");
        expect(second).toBeDefined();
        expect(second?.waitId).not.toBe(first?.waitId);
    });
});

describe("committing", () => {
    test("covers the window before it commits, and says so", async () => {
        const report = deferred<UnsavedReport | null>();
        const f = setup({ freezeWindow: () => report.promise });
        void f.wait.begin("update");
        await f.settle();
        expect(f.phase()).toBe("committing");
        expect(f.sent("commit")).toEqual([]);
        report.resolve(NOTHING_UNSAVED);
        await f.settle();
        expect(f.sent("commit")).toHaveLength(1);
    });

    test("an update that can't be installed any more ends the wait", async () => {
        const f = setup();
        await f.waitForChat();
        f.canInstall = false;
        f.blockers = [];
        await f.advance(1_000);
        expect(f.events).toEqual([]);
        expect(f.phase()).toBe("idle");
        expect(f.sent("cancel")).toHaveLength(1);
    });

    test("unsaved work first reported by the freeze holds the restart", async () => {
        const f = setup({ freezeWindow: async () => unsaved(4) });
        void f.wait.begin("update");
        await f.advance(3_000);
        expect(f.events).toEqual(["release"]);
        expect(f.sent("commit")).toEqual([]);
        expect(f.phase()).toBe("waiting");
        expect(f.wait.getView()).toMatchObject({ unsaved: unsaved(4), confirmUnsaved: false });
    });

    test("a key press just before the cover came up holds the restart", async () => {
        const f = setup({
            freezeWindow: async () => {
                if (f.lastKeyPressAt === 0) f.lastKeyPressAt = f.now();
                return NOTHING_UNSAVED;
            },
        });
        await f.waitForChat();
        f.blockers = [];
        await f.advance(1_000);
        expect(f.events).toEqual(["release"]);
        await f.advance(9_000);
        expect(f.sent("commit")).toEqual([]);
        await f.advance(1_000);
        expect(f.events).toEqual(["release", "stop", "install"]);
    });

    test("no answer from the window holds the restart, and it is asked again later", async () => {
        let asked = 0;
        const f = setup({
            freezeWindow: async () => {
                asked += 1;
                return null;
            },
        });
        void f.wait.begin("update");
        await f.advance(4_900);
        expect(f.events).toEqual(["release"]);
        expect(asked).toBe(1);
        await f.advance(1_000);
        expect(asked).toBe(2);
        expect(f.sent("commit")).toEqual([]);
    });

    test("not ready: uncovers the window and doesn't commit again for 5 seconds", async () => {
        const f = setup();
        const status = { waiting: true, totalChats: 1, blockers: [], terminals: 0, devServers: 0 };
        f.reply("commit", { http: 409, body: { outcome: "not-ready", status } }, COMMITTED);
        void f.wait.begin("update");
        await f.settle();
        expect(f.events).toEqual(["freeze", "release"]);
        expect(f.phase()).toBe("waiting");
        await f.advance(4_900);
        expect(f.sent("commit")).toHaveLength(1);
        await f.advance(1_000);
        expect(f.sent("commit")).toHaveLength(2);
        expect(f.events).toContain("install");
    });

    test("a list that can't be saved is shown and not tried again", async () => {
        const f = setup();
        f.reply("commit", SAVE_FAILED);
        void f.wait.begin("update");
        await f.advance(20_000);
        expect(f.sent("commit")).toHaveLength(1);
        expect(f.events).toEqual(["freeze", "release"]);
        expect(f.wait.getView()).toMatchObject({
            phase: "waiting",
            error: { kind: "save-failed", message: "disk full" },
        });
        f.reply("commit", COMMITTED);
        void f.wait.force({ confirmedRevision: null, withoutList: true });
        await f.settle();
        expect(f.sent("commit")[1]).toMatchObject({ force: true, withoutList: true });
        expect(f.events).toContain("install");
        expect(f.wait.getView().error).toBeNull();
    });

    test("Try again after a failed save waits for a chat that started meanwhile", async () => {
        const f = setup();
        f.reply("commit", SAVE_FAILED);
        void f.wait.begin("update");
        await f.settle();
        expect(f.wait.getView().error?.kind).toBe("save-failed");
        f.reply("commit", COMMITTED);
        f.blockers = [WORKING];
        void f.wait.force({ confirmedRevision: null, withoutList: false });
        await f.advance(20_000);
        expect(f.wait.getView()).toMatchObject({ phase: "waiting", error: null });
        expect(f.sent("commit")).toHaveLength(1);
        f.blockers = [];
        await f.advance(20_000);
        expect(f.sent("commit")).toHaveLength(2);
        expect(f.sent("commit")[1]).toMatchObject({ force: false });
        expect(f.events).toContain("install");
    });

    test("a double click on Try again doesn't force, a later Update now does", async () => {
        const f = setup();
        f.reply("commit", SAVE_FAILED);
        void f.wait.begin("update");
        await f.settle();
        f.reply("commit", COMMITTED);
        f.blockers = [WORKING];
        void f.wait.force(FORCE);
        void f.wait.force(FORCE);
        await f.advance(400);
        // By then the button says Update now.
        void f.wait.force(FORCE);
        await f.advance(5_000);
        expect(f.sent("commit")).toHaveLength(1);
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.sent("commit")[1]).toMatchObject({ force: true });
    });

    test("Try again after a failed Update now still doesn't wait", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("commit", SAVE_FAILED);
        void f.wait.force(FORCE);
        await f.settle();
        f.reply("commit", COMMITTED);
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.sent("commit")[1]).toMatchObject({ force: true, withoutList: false });
        expect(f.events).toContain("install");
    });

    test("the backend exits before its answer arrives: installs once", async () => {
        const f = setup();
        f.replies.commit = () => {
            f.exited = true;
            return "down";
        };
        void f.wait.begin("update");
        await f.advance(40_000);
        expect(f.events.filter((e) => e === "install")).toHaveLength(1);
        expect(f.events).not.toContain("release");
    });

    test("a commit without an answer keeps the cover, and the next one gets the answer", async () => {
        const f = setup();
        f.reply("commit", "hang", COMMITTED);
        void f.wait.begin("update");
        await f.advance(9_999);
        expect(f.wait.getView()).toMatchObject({ phase: "committing", backendUnreachable: false });
        await f.advance(500);
        expect(f.wait.getView()).toMatchObject({ phase: "committing", backendUnreachable: true });
        await f.advance(1_000);
        const [first, second] = f.sent("commit");
        expect(second).toEqual(first);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
        expect(f.wait.getView().backendUnreachable).toBe(false);
    });

    test("Restart now under the cover forces a commit that has no answer", async () => {
        const f = setup();
        f.replies.commit = (request) => (request.force ? COMMITTED : "hang");
        void f.wait.begin("update");
        await f.advance(12_000);
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.sent("commit").at(-1)).toMatchObject({ force: true });
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });
});

describe("forcing", () => {
    test("commits at once, although a chat is working", async () => {
        const f = setup();
        await f.forced();
        expect(f.sent("commit")).toMatchObject([{ force: true, withoutList: false }]);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("does nothing without a wait", async () => {
        const f = setup();
        await f.wait.force(FORCE);
        expect(f.requests).toEqual([]);
        expect(f.events).toEqual([]);
    });

    test("a second click changes nothing", async () => {
        const f = setup();
        await f.waitForChat();
        void f.wait.force(FORCE);
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.sent("commit")).toHaveLength(1);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("unsaved work that changed since it was confirmed is asked about again", async () => {
        const f = setup({ freezeWindow: async () => unsaved(4) });
        await f.forced({ confirmedRevision: 3, withoutList: false });
        expect(f.sent("commit")).toEqual([]);
        expect(f.events).toEqual(["release"]);
        expect(f.wait.getView()).toMatchObject({
            phase: "waiting",
            unsaved: unsaved(4),
            confirmUnsaved: true,
        });
        void f.wait.force({ confirmedRevision: 4, withoutList: false });
        await f.settle();
        expect(f.sent("commit")).toHaveLength(1);
        expect(f.wait.getView().confirmUnsaved).toBe(false);
    });

    test("the question goes away once nothing is unsaved", async () => {
        const f = setup({ freezeWindow: async () => unsaved(4) });
        await f.forced();
        f.wait.setUnsaved({ revision: 5, items: [] });
        expect(f.wait.getView().confirmUnsaved).toBe(false);
    });

    test("no answer from the window: asks natively, and Cancel sends no commit", async () => {
        const f = setup({
            freezeWindow: async () => null,
            confirmUnresponsive: async () => false,
        });
        await f.forced();
        expect(f.sent("commit")).toEqual([]);
        expect(f.events).toEqual(["release"]);
        expect(f.phase()).toBe("waiting");
    });

    test("no answer from the window: Restart anyway goes on", async () => {
        const f = setup({ freezeWindow: async () => null });
        await f.forced();
        expect(f.events).toEqual(["ask", "stop", "install"]);
    });

    test("a commit that gets no answer isn't carried out before the owner was warned", async () => {
        const f = setup();
        f.reply("commit", "hang");
        await f.forced();
        await f.advance(16_000);
        expect(f.events).toEqual(["freeze"]);
        expect(f.wait.getView()).toMatchObject({ phase: "committing", backendUnreachable: true });
        void f.wait.force(FORCE);
        await f.advance(15_000);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("without the list there is nothing to warn about", async () => {
        const f = setup();
        f.reply("commit", "hang");
        await f.forced({ confirmedRevision: null, withoutList: true });
        await f.advance(15_000);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("an unreachable backend is stopped after 15 seconds, and only then it installs", async () => {
        const stopped = deferred<boolean>();
        const f = setup({ stopBackend: () => stopped.promise });
        await f.waitForChat();
        f.reply("status", "down");
        f.reply("commit", "hang");
        await f.advance(3_000);
        expect(f.wait.getView().backendUnreachable).toBe(true);
        void f.wait.force(FORCE);
        await f.advance(14_999);
        expect(f.phase()).toBe("committing");
        await f.advance(1_000);
        expect(f.phase()).toBe("restarting");
        expect(f.events).toEqual(["freeze"]);
        stopped.resolve(true);
        await f.settle();
        expect(f.events).toEqual(["freeze", "install"]);
    });

    test("a backend that never exits: installs nothing until it is tried again", async () => {
        const answers = [false, true];
        const f = setup({ stopBackend: async () => answers.shift() ?? true });
        await f.forced();
        await f.advance(60_000);
        expect(f.events).toEqual(["freeze"]);
        expect(f.wait.getView()).toMatchObject({
            phase: "restarting",
            error: { kind: "still-running" },
        });
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.events).toEqual(["freeze", "install"]);
        expect(f.wait.getView().error).toBeNull();
    });
});

describe("a failed install", () => {
    const failures: [string, () => boolean][] = [
        ["returns false", () => false],
        [
            "throws",
            () => {
                throw new Error("no");
            },
        ],
    ];
    test.each(failures)("%s: opens the app again", async (_name, install) => {
        const f = setup({ install });
        void f.wait.begin("update");
        await f.advance(60_000);
        expect(f.events).toEqual(["freeze", "stop", "relaunch: install failed"]);
    });

    test("reported by the updater, before or after install() returns: opens the app once", async () => {
        for (const during of [true, false]) {
            const f = setup({
                install: () => {
                    if (during) f.wait.installFailed();
                    return !during;
                },
            });
            void f.wait.begin("update");
            await f.settle();
            f.wait.installFailed();
            await f.advance(60_000);
            expect(f.events).toEqual(["freeze", "stop", "relaunch: install failed"]);
        }
    });

    test("the app still runs 30 seconds later: opens it again", async () => {
        const f = setup();
        void f.wait.begin("update");
        await f.advance(29_999);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
        await f.advance(1);
        expect(f.events.at(-1)).toBe("relaunch: install failed");
    });

    test("a failure outside a restart changes nothing", () => {
        const f = setup();
        f.wait.installFailed();
        expect(f.events).toEqual([]);
    });
});

describe("cancelling", () => {
    test("while waiting: idle at once, and repeated until the backend confirms it", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("cancel", "down", "down", CANCELLED);
        void f.wait.cancel();
        expect(f.phase()).toBe("idle");
        await f.advance(10_000);
        expect(f.sent("cancel")).toHaveLength(3);
        expect(new Set(f.requests.map((r) => r.waitId)).size).toBe(1);
        expect(f.events).toEqual([]);
        expect(f.wait.getView()).toMatchObject({ reason: null, status: null });
    });

    test("isn't repeated once the backend has exited", async () => {
        const f = setup();
        await f.waitForChat();
        f.exited = true;
        void f.wait.cancel();
        await f.advance(10_000);
        expect(f.sent("cancel").length).toBeLessThan(2);
    });

    test("a new wait starts only after the old one's cancel was confirmed", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("cancel", "down", "down", CANCELLED);
        void f.wait.cancel();
        await f.settle();
        void f.wait.begin("restart");
        await f.settle();
        expect(f.phase()).toBe("waiting");
        expect(f.sent("wait")).toHaveLength(1);
        await f.advance(1_000);
        expect(f.requests.slice(-2).map((r) => r.action)).toEqual(["cancel", "wait"]);
        expect(f.sent("wait")[1]?.waitId).not.toBe(f.sent("wait")[0]?.waitId);
    });

    test("does nothing without a wait and during the restart", async () => {
        const f = setup();
        await f.wait.cancel();
        expect(f.requests).toEqual([]);
        void f.wait.begin("update");
        await f.settle();
        await f.wait.cancel();
        expect(f.sent("cancel")).toEqual([]);
        expect(f.phase()).toBe("restarting");
    });

    test("while committing: the cover stays until the backend says it is cancelled", async () => {
        const f = setup();
        const answer = deferred<Reply>();
        f.reply("commit", "hang");
        f.replies.cancel = () => answer.promise;
        void f.wait.begin("update");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        expect(f.events).toEqual(["freeze"]);
        expect(f.phase()).toBe("committing");
        answer.resolve(CANCELLED);
        await f.advance(60_000);
        expect(f.events).toEqual(["freeze", "release"]);
        expect(f.phase()).toBe("idle");
        expect(f.sent("commit")).toHaveLength(1);
    });

    test("during the freeze: sends no commit", async () => {
        const report = deferred<UnsavedReport | null>();
        const f = setup({ freezeWindow: () => report.promise });
        void f.wait.begin("update");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        report.resolve(NOTHING_UNSAVED);
        await f.settle();
        expect(f.sent("commit")).toEqual([]);
        expect(f.events).toEqual(["release"]);
        expect(f.phase()).toBe("idle");
    });

    test("a commit that ends without a restart waits for the cancel's answer", async () => {
        const f = setup();
        const cancelled = deferred<Reply>();
        const committed = deferred<Reply>();
        f.replies.commit = () => committed.promise;
        f.replies.cancel = () => cancelled.promise;
        void f.wait.begin("update");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        committed.resolve(SAVE_FAILED);
        await f.settle();
        expect(f.phase()).toBe("committing");
        cancelled.resolve(CANCELLED);
        await f.settle();
        expect(f.wait.getView()).toMatchObject({ phase: "idle", error: null });
    });

    test("a commit that won goes on", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", { body: { outcome: "committed" } });
        void f.wait.begin("update");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("the backend exits before it answers: the restart goes on", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        f.exited = true;
        await f.advance(3_000);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("a forced commit without an answer isn't carried out after Cancel", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", "hang");
        await f.forced();
        void f.wait.cancel();
        await f.advance(30_000);
        expect(f.events).toEqual(["freeze"]);
        expect(f.phase()).toBe("committing");
        expect(f.wait.getView().backendUnreachable).toBe(true);
        void f.wait.force(FORCE);
        // 2 s for the cancel, which is tried once more, and 15 s for the commit.
        await f.advance(17_000);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("Restart now after a cancel whose answer got lost still restarts", async () => {
        for (const arrived of [true, false]) {
            const f = setup();
            const refused = new Set<string | undefined>();
            let waitingId: string | undefined;
            let isDown = true;
            f.replies.wait = ({ waitId }) => {
                waitingId = waitId;
                return { body: { waiting: true, blockers: [] } };
            };
            f.replies.cancel = ({ waitId }) => {
                if (arrived || !isDown) {
                    refused.add(waitId);
                    if (waitingId === waitId) waitingId = undefined;
                }
                return isDown ? "hang" : CANCELLED;
            };
            f.replies.commit = ({ waitId }) => {
                if (isDown) return "hang";
                const isReplaced = waitingId !== undefined && waitingId !== waitId;
                if (!refused.has(waitId) && !isReplaced) return COMMITTED;
                const status = { waiting: false, blockers: [WORKING] };
                return { http: 409, body: { outcome: "not-ready", status } };
            };
            void f.wait.begin("update");
            await f.settle();
            void f.wait.cancel();
            await f.advance(2_500);
            isDown = false;
            void f.wait.force(FORCE);
            await f.settle();
            expect(f.events).toEqual(["freeze", "stop", "install"]);
        }
    });

    test("a second Cancel keeps the cover until the first commit can't win any more", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.settle();
        const first = f.sent("commit")[0]?.waitId;
        void f.wait.cancel();
        await f.advance(2_500);
        void f.wait.force(FORCE);
        await f.settle();
        const answer = deferred<Reply>();
        f.replies.cancel = ({ waitId }) => (waitId === first ? answer.promise : CANCELLED);
        void f.wait.cancel();
        await f.settle();
        expect(f.events).toEqual(["freeze"]);
        expect(f.phase()).toBe("committing");
        answer.resolve({ body: { outcome: "committed" } });
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "install"]);
    });

    test("a second Cancel also reaches the current commit while the first one has no answer", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.advance(1_000);
        void f.wait.cancel();
        await f.advance(2_500);
        void f.wait.force(FORCE);
        await f.advance(2_500);
        const current = f.sent("commit").at(-1)?.waitId;
        void f.wait.cancel();
        await f.settle();
        expect(f.sent("cancel").at(-1)?.waitId).toBe(current);
        expect(current).not.toBe(f.sent("commit")[0]?.waitId);
    });

    test("a commit that won goes on at once, without the answer about the other one", async () => {
        const f = setup();
        f.reply("commit", "hang");
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.settle();
        const first = f.sent("commit")[0]?.waitId;
        void f.wait.cancel();
        await f.advance(2_500);
        void f.wait.force(FORCE);
        await f.advance(2_500);
        f.replies.cancel = ({ waitId }) =>
            waitId === first ? { body: { outcome: "committed" } } : "hang";
        const allowed = f.wait.allowQuit();
        await f.settle();
        expect(f.events).toEqual(["freeze", "stop", "install"]);
        expect(await allowed).toBe(false);
    });

    test("every ended wait is cancelled, also when a newer one was cancelled first", async () => {
        const f = setup();
        await f.waitForChat();
        const first = f.sent("wait")[0]?.waitId;
        f.reply("cancel", "down");
        void f.wait.cancel();
        await f.settle();
        void f.wait.begin("restart");
        await f.settle();
        void f.wait.cancel();
        await f.settle();
        f.requests.length = 0;
        f.reply("cancel", CANCELLED);
        await f.advance(5_000);
        expect(f.sent("cancel").map((r) => r.waitId)).toContain(first);
        expect(f.sent("cancel").length).toBeLessThan(3);
    });

    test("forcing a new wait first ends the old one", async () => {
        const f = setup();
        await f.waitForChat();
        f.reply("cancel", "down", "down", CANCELLED);
        void f.wait.cancel();
        await f.settle();
        void f.wait.begin("update");
        await f.settle();
        void f.wait.force(FORCE);
        await f.settle();
        expect(f.requests.slice(-2).map((r) => r.action)).toEqual(["cancel", "commit"]);
        expect(f.requests.at(-2)?.waitId).toBe(f.sent("wait")[0]?.waitId);
        expect(f.sent("cancel")).toHaveLength(3);
        expect(f.events).toContain("install");
    });
});

describe("a backend that exits to change its data folder", () => {
    test("opens the app again, also during a wait", async () => {
        const f = setup();
        f.wait.dataFolderChanged();
        expect(f.events).toEqual(["relaunch"]);
        expect(await f.wait.allowQuit()).toBe(true);

        const g = setup();
        await g.waitForChat();
        g.exited = true;
        g.wait.dataFolderChanged();
        await g.advance(20_000);
        expect(g.events).toEqual(["relaunch"]);
        expect(await g.wait.allowQuit()).toBe(true);
    });

    test("while the window is being covered: opens it again if the restart doesn't go on", async () => {
        const report = deferred<UnsavedReport | null>();
        const f = setup({ freezeWindow: () => report.promise });
        void f.wait.begin("update");
        await f.settle();
        f.exited = true;
        f.wait.dataFolderChanged();
        expect(f.events).toEqual([]);
        report.resolve(null);
        await f.advance(20_000);
        expect(f.events).toEqual(["relaunch"]);
    });

    test("while the window is being covered: a restart that goes on does it once", async () => {
        const report = deferred<UnsavedReport | null>();
        const f = setup({ freezeWindow: () => report.promise });
        void f.wait.begin("update");
        await f.settle();
        f.exited = true;
        f.wait.dataFolderChanged();
        report.resolve(NOTHING_UNSAVED);
        await f.advance(20_000);
        expect(f.events).toEqual(["stop", "install"]);
    });

    test("doesn't open an app that is quitting", async () => {
        const f = setup();
        expect(await f.wait.allowQuit()).toBe(true);
        f.wait.dataFolderChanged();
        expect(f.events).toEqual([]);
    });
});

describe("quitting", () => {
    test("is allowed without a wait and while waiting, which it ends", async () => {
        const f = setup();
        expect(await f.wait.allowQuit()).toBe(true);
        const g = setup();
        await g.waitForChat();
        expect(await g.wait.allowQuit()).toBe(true);
        g.blockers = [];
        await g.advance(20_000);
        expect(g.events).toEqual([]);
        // Its held messages must not go out right before the quit.
        expect(g.sent("cancel")).toEqual([]);
        expect(g.phase()).toBe("idle");
    });

    test("while committing: cancelled, so it quits and installs nothing", async () => {
        const f = setup();
        f.reply("commit", "hang");
        void f.wait.begin("update");
        await f.settle();
        expect(await f.wait.allowQuit()).toBe(true);
        // Its held messages must not go out right before the quit.
        expect(f.sent("cancel")).toMatchObject([{ quitting: true }]);
        await f.advance(60_000);
        expect(f.events).not.toContain("install");
        expect(f.events).not.toContain("stop");
    });

    test("a Cancel while committing gives the held messages back", async () => {
        const f = setup();
        f.reply("commit", "hang");
        void f.wait.begin("update");
        await f.settle();
        await f.wait.cancel();
        expect(f.sent("cancel")).toHaveLength(1);
        expect(f.sent("cancel")[0]).not.toHaveProperty("quitting");
    });

    test("while committing: the backend exits first, so the restart finishes", async () => {
        const f = setup();
        const answer = deferred<Reply>();
        f.replies.commit = () => answer.promise;
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.settle();
        const allowed = f.wait.allowQuit();
        f.exited = true;
        answer.resolve("down");
        await f.advance(1_000);
        expect(await allowed).toBe(false);
        expect(f.events).toEqual(["freeze", "stop", "install"]);
        expect(await f.wait.allowQuit()).toBe(true);
    });

    test("while committing: no answer in 5 seconds, so it quits, even if the commit wins later", async () => {
        const f = setup();
        const answer = deferred<Reply>();
        f.replies.commit = () => answer.promise;
        f.reply("cancel", "hang");
        void f.wait.begin("update");
        await f.settle();
        const answers: boolean[] = [];
        void f.wait.allowQuit().then((allowed) => answers.push(allowed));
        await f.advance(4_999);
        expect(answers).toEqual([]);
        await f.advance(1);
        expect(answers).toEqual([true]);
        answer.resolve(COMMITTED);
        await f.advance(60_000);
        expect(f.events).toEqual(["freeze"]);
        await f.wait.begin("update");
        expect(f.sent("wait")).toHaveLength(1);
    });

    test("during the restart: refused until the restart quits by itself", async () => {
        const stopped = deferred<boolean>();
        const f = setup({ stopBackend: () => stopped.promise });
        void f.wait.begin("update");
        await f.settle();
        expect(await f.wait.allowQuit()).toBe(false);
        stopped.resolve(true);
        await f.settle();
        expect(f.events).toContain("install");
        expect(await f.wait.allowQuit()).toBe(true);
    });

    test("is allowed when the old backend can't be stopped", async () => {
        const f = setup({ stopBackend: async () => false });
        await f.forced();
        expect(await f.wait.allowQuit()).toBe(true);
        await f.wait.force(FORCE);
        expect(f.events).toEqual(["freeze"]);
    });
});
