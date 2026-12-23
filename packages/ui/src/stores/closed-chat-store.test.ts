import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CLOSED_CHATS_OUTDATED, MSG } from "@taskflow/shared";
import type {
    ClosedChat,
    ClosedChatRestoreResponse,
    Project,
    SessionRef,
    Task,
} from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui";
import { notifyBackendReady } from "@/lib/backend-ready";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useClosedChatStore } from "./closed-chat-store";
import { useMarkdownInputStore } from "./markdown-input-store";
import { useProjectStore } from "./project-store";
import { forgetSession, noteSessionBackend } from "./session-activity";
import { createSessionTab } from "./session-helpers";
import { useSessionStore } from "./session-store";
import { resetBackend } from "./store-reset";
import { useTaskStore } from "./task-store";
import { useUIStore } from "./ui-store";

const BACKEND = "closed-chats";
const KEY = "task:t1";

function task(id: string, sessions: SessionRef[] = []): Scoped<Task> {
    return {
        id,
        projectId: "p1",
        title: id,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: "2026-12-22T00:00:00.000Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        backendId: BACKEND,
    };
}

const project: Scoped<Project> = {
    id: "p1",
    name: "p1",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-22T00:00:00.000Z",
    backendId: BACKEND,
};

function ref(id: string): SessionRef {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: id,
        createdAt: "2026-12-22T09:00:00.000Z",
        state: "live",
    };
}

function chat(id: string, over: Partial<ClosedChat> = {}): ClosedChat {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: id,
        createdAt: "2026-12-22T09:00:00.000Z",
        closedAt: "2026-12-22T10:00:00.000Z",
        restorable: true,
        ...over,
    };
}

/** The machine: open chats and history per workspace key, as the real backend keeps them. */
let open: Record<string, string[]>;
let history: Record<string, ClosedChat[]>;
/** Set to answer a request type differently: a value, an Error, or a promise of either. */
let answers: Partial<Record<string, (payload: unknown) => unknown>>;
let server: TestServer;

function changed(key: string): void {
    const [kind, id] = key.split(":");
    server.broadcast(
        MSG.CLOSED_CHATS_CHANGED,
        kind === "task" ? { taskId: id } : { projectId: id },
    );
}

function ownerOf(sessionId: string, lists: Record<string, { id: string }[]>): string {
    const key = Object.keys(lists).find((k) => lists[k]?.some((c) => c.id === sessionId));
    if (!key) throw new Error(`unknown session ${sessionId}`);
    return key;
}

function closeOnBackend(sessionId: string): void {
    const key = Object.keys(open).find((k) => open[k]?.includes(sessionId));
    if (!key) return;
    open[key] = (open[key] ?? []).filter((id) => id !== sessionId);
    history[key] = [chat(sessionId), ...(history[key] ?? [])];
    changed(key);
}

function restoreOnBackend(sessionId: string): ClosedChatRestoreResponse {
    const key = ownerOf(sessionId, history);
    history[key] = (history[key] ?? []).filter((c) => c.id !== sessionId);
    open[key] = [...(open[key] ?? []), sessionId];
    changed(key);
    return { sessionId, outcome: "resumed" };
}

function respond(type: string, payload: unknown): unknown {
    const custom = answers[type];
    if (custom) return custom(payload);
    const p = payload as { taskId?: string; projectId?: string; sessionId: string };
    switch (type) {
        case MSG.CLOSED_CHAT_LIST:
            return {
                chats: history[p.taskId ? `task:${p.taskId}` : `project:${p.projectId}`] ?? [],
            };
        case MSG.CLOSED_CHAT_RESTORE:
            return restoreOnBackend(p.sessionId);
        case MSG.CLOSED_CHAT_DELETE: {
            const key = ownerOf(p.sessionId, history);
            history[key] = (history[key] ?? []).filter((c) => c.id !== p.sessionId);
            return { success: true };
        }
        case MSG.SESSION_CLOSE:
            closeOnBackend(p.sessionId);
            return { success: true };
        case MSG.TASK_LIST:
            return {
                tasks: ["t1", "t2"].map((id) => task(id, (open[`task:${id}`] ?? []).map(ref))),
            };
        case MSG.PROJECT_LIST:
            return { projects: [{ ...project, sessions: (open["project:p1"] ?? []).map(ref) }] };
        default:
            return {};
    }
}

/** The sidebar does this in the app: records become tabs. */
let stopSync: () => void;

const slice = (key = KEY) => useClosedChatStore.getState().byWorkspace[key];
const ids = (key = KEY) => slice(key)?.chats.map((c) => c.id);
const store = () => useClosedChatStore.getState();
const sentTo = (type: string) => server.received.filter((r) => r.type === type);
const restored = () =>
    sentTo(MSG.CLOSED_CHAT_RESTORE).map((r) => (r.payload as { sessionId: string }).sessionId);

function gate(): { wait: Promise<undefined>; release: () => void } {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    return { wait: promise, release: () => resolve(undefined) };
}

/** The message a promise fails with; null when it doesn't. */
function failure(promise: Promise<unknown>): Promise<string | null> {
    return promise.then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
}

async function until(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("timed out waiting for the store");
        await Bun.sleep(5);
    }
}

const tabIds = () => (useSessionStore.getState().tabsByWorkspace[KEY] ?? []).map((t) => t.id);

function openOnBackend(sessionId: string, key = KEY): void {
    open[key] = [...(open[key] ?? []), sessionId];
}

/** An open chat with its tab, in `paneKey`. */
function openChat(sessionId: string, paneKey = KEY): void {
    openOnBackend(sessionId, paneKey.replace(":right", ""));
    noteSessionBackend(sessionId, BACKEND);
    useSessionStore.getState().addTab(paneKey, createSessionTab(ref(sessionId)));
}

beforeEach(async () => {
    open = {};
    history = {};
    answers = {};
    server = startTestServer(BACKEND, respond);
    await openConnection(BACKEND, server.origin);
    useTaskStore.setState({ tasks: [task("t1"), task("t2")], activeTaskId: "t1" });
    useProjectStore.setState({ projects: [project] });
    stopSync = useTaskStore.subscribe((state, previous) => {
        if (state.tasks !== previous.tasks) {
            useSessionStore.getState().syncWithTasks(BACKEND, state.tasks);
        }
    });
});

afterEach(() => {
    stopSync();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
    useTaskStore.setState({ tasks: [], activeTaskId: null });
    useProjectStore.setState({ projects: [] });
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
    useUIStore.setState({ splitByWorkspace: {}, focusedPanel: "workspace" });
});

describe("fetch", () => {
    it("loads a task's and a project's chats", async () => {
        history = { [KEY]: [chat("a")], "project:p1": [chat("b")] };
        const loading = store().fetch(KEY);
        expect(slice()?.status).toBe("loading");
        await loading;
        await store().fetch("project:p1");
        expect(slice()?.status).toBe("ready");
        expect(ids()).toEqual(["a"]);
        expect(ids("project:p1")).toEqual(["b"]);
        expect(sentTo(MSG.CLOSED_CHAT_LIST).map((r) => r.payload)).toEqual([
            { taskId: "t1" },
            { projectId: "p1" },
        ]);
    });

    it("asks nothing for the master workspace", async () => {
        await store().fetch("master");
        expect(sentTo(MSG.CLOSED_CHAT_LIST)).toEqual([]);
        expect(slice("master")).toBeUndefined();
    });

    it("tells an old backend from a failure", async () => {
        answers[MSG.CLOSED_CHAT_LIST] = () =>
            new Error("No handler for message type: closed-chat:list");
        await store().fetch(KEY);
        expect(slice()?.status).toBe("outdated");

        answers[MSG.CLOSED_CHAT_LIST] = () => new Error("No handler for you");
        await store().fetch(KEY);
        expect(slice()).toMatchObject({ status: "error", error: "No handler for you" });

        answers[MSG.CLOSED_CHAT_LIST] = undefined;
        await store().fetch(KEY);
        expect(slice()?.status).toBe("ready");
        expect(slice()?.error).toBeUndefined();
    });

    it("keeps a late answer for another workspace out of the open one", async () => {
        const first = gate();
        history = { [KEY]: [chat("a")], "task:t2": [chat("b")] };
        answers[MSG.CLOSED_CHAT_LIST] = async (payload) => {
            const { taskId } = payload as { taskId: string };
            if (taskId === "t1") await first.wait;
            return { chats: history[`task:${taskId}`] };
        };
        const late = store().fetch(KEY);
        await store().fetch("task:t2");
        first.release();
        await late;
        expect(ids("task:t2")).toEqual(["b"]);
        expect(ids()).toEqual(["a"]);
    });

    it("keeps the newest answer when an older one arrives after it", async () => {
        const first = gate();
        let calls = 0;
        answers[MSG.CLOSED_CHAT_LIST] = async () => {
            calls += 1;
            if (calls > 1) return { chats: [chat("new")] };
            await first.wait;
            return { chats: [chat("old")] };
        };
        const older = store().fetch(KEY);
        await store().fetch(KEY);
        first.release();
        await older;
        expect(ids()).toEqual(["new"]);
    });
});

describe("refreshing", () => {
    it("follows the backend's broadcasts for loaded workspaces only", async () => {
        await store().fetch(KEY);
        history = { [KEY]: [chat("a")], "task:t2": [chat("b")] };
        changed("task:t2");
        changed(KEY);
        await until(() => ids()?.length === 1);
        expect(slice("task:t2")).toBeUndefined();
    });

    it("asks again when the machine is back", async () => {
        answers[MSG.CLOSED_CHAT_LIST] = () => new Error("WebSocket closed");
        await store().fetch(KEY);
        answers[MSG.CLOSED_CHAT_LIST] = undefined;
        history[KEY] = [chat("a")];
        notifyBackendReady("another-machine");
        notifyBackendReady(BACKEND);
        await until(() => slice()?.status === "ready");
        expect(ids()).toEqual(["a"]);
        expect(sentTo(MSG.CLOSED_CHAT_LIST)).toHaveLength(2);
    });

    it("drops a detached machine's chats, also those still on their way", async () => {
        const answer = gate();
        await store().fetch("task:t2");
        answers[MSG.CLOSED_CHAT_LIST] = async () => {
            await answer.wait;
            return { chats: [chat("a")] };
        };
        const late = store().fetch(KEY);
        resetBackend("another-machine");
        expect(slice("task:t2")).toBeDefined();
        resetBackend(BACKEND);
        answer.release();
        await late;
        expect(store().byWorkspace).toEqual({});
    });
});

describe("restore", () => {
    it("opens the chat's tab, activates it and focuses the workspace", async () => {
        openChat("other");
        history[KEY] = [chat("a")];
        await store().fetch(KEY);
        useUIStore.setState({
            focusedPanel: "fileexplorer",
            splitByWorkspace: { [KEY]: { open: true, ratio: 0.5, activePane: "right" } },
        });
        useSessionStore.setState({ lastTerminalSize: { cols: 101, rows: 41 } });
        useProjectStore.setState({ showArchivedProjects: true });
        const restoring = store().restore(KEY, "a");
        expect(store().rows["a"]).toEqual({ backendId: BACKEND, busy: true });
        expect((await restoring)?.outcome).toBe("resumed");
        await until(() => useSessionStore.getState().activeTabByWorkspace[KEY] === "a");
        expect(sentTo(MSG.CLOSED_CHAT_RESTORE)[0]?.payload).toEqual({
            sessionId: "a",
            cols: 101,
            rows: 41,
        });
        expect(ids()).toEqual([]);
        expect(store().rows["a"]).toBeUndefined();
        expect(useUIStore.getState().focusedPanel).toBe("workspace");
        // The restored chat took the project out of the archive.
        expect(useProjectStore.getState().showArchivedProjects).toBe(false);
        expect(useUIStore.getState().splitByWorkspace[KEY]?.activePane).toBe("left");
    });

    it("does not take the focus when another workspace is open by then", async () => {
        history[KEY] = [chat("a")];
        const answer = gate();
        answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
            await answer.wait;
            return restoreOnBackend("a");
        };
        const restoring = store().restore(KEY, "a");
        useTaskStore.setState({ activeTaskId: "t2" });
        useUIStore.setState({ focusedPanel: "sidebar" });
        answer.release();
        await restoring;
        await until(() => useSessionStore.getState().activeTabByWorkspace[KEY] === "a");
        expect(useUIStore.getState().focusedPanel).toBe("sidebar");
    });

    it("activates the tab while the agent still starts, and only once", async () => {
        openChat("other");
        history[KEY] = [chat("a")];
        const agent = gate();
        answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
            const response = restoreOnBackend("a");
            await agent.wait;
            return response;
        };
        const restoring = store().restore(KEY, "a");
        await until(() => open[KEY]?.includes("a") ?? false);
        await useTaskStore.getState().fetchTasks(BACKEND);
        expect(useSessionStore.getState().activeTabByWorkspace[KEY]).toBe("a");
        useSessionStore.getState().setActiveTab(KEY, "other");
        agent.release();
        await restoring;
        expect(useSessionStore.getState().activeTabByWorkspace[KEY]).toBe("other");
    });

    it("is no failure when the chat is closed again while its agent starts", async () => {
        history[KEY] = [chat("a")];
        await store().fetch(KEY);
        const cancelled = gate();
        answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
            restoreOnBackend("a");
            await cancelled.wait;
            return new Error("Session launch was cancelled");
        };
        const restoring = store().restoreLast(KEY);
        await until(() => open[KEY]?.includes("a") ?? false);
        await useTaskStore.getState().fetchTasks(BACKEND);
        await useSessionStore.getState().closeTab(KEY, "a");
        cancelled.release();
        expect(await failure(restoring)).toBeNull();
        expect(store().rows["a"]).toBeUndefined();
        await until(() => ids()?.includes("a") ?? false);
        answers[MSG.CLOSED_CHAT_RESTORE] = undefined;
        await store().restoreLast(KEY);
        expect(open[KEY]).toEqual(["a"]);
    });

    it("reopens the chat closed during its restore, not an older one", async () => {
        history[KEY] = [chat("a"), chat("older")];
        const cancelled = gate();
        answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
            answers[MSG.CLOSED_CHAT_RESTORE] = undefined;
            restoreOnBackend("a");
            await cancelled.wait;
            return new Error("Session launch was cancelled");
        };
        const restoring = store().restore(KEY, "a");
        await until(() => open[KEY]?.includes("a") ?? false);
        await useTaskStore.getState().fetchTasks(BACKEND);
        await useSessionStore.getState().closeTab(KEY, "a");
        const reopening = store().restoreLast(KEY);
        await Bun.sleep(30);
        cancelled.release();
        await Promise.all([restoring, reopening]);
        expect(restored()).toEqual(["a", "a"]);
        expect(open[KEY]).toEqual(["a"]);
    });

    it("does not activate a tab that opens after the restore failed", async () => {
        openChat("other");
        useSessionStore.getState().setActiveTab(KEY, "other");
        history[KEY] = [chat("a")];
        answers[MSG.CLOSED_CHAT_RESTORE] = () => new Error("Owner is being removed");
        await failure(store().restore(KEY, "a"));
        restoreOnBackend("a");
        await useTaskStore.getState().fetchTasks(BACKEND);
        expect(useSessionStore.getState().tabsByWorkspace[KEY]).toHaveLength(2);
        expect(useSessionStore.getState().activeTabByWorkspace[KEY]).toBe("other");
    });

    it("opens its tab while a new session beside it starts", async () => {
        history[KEY] = [chat("a")];
        const launch = gate();
        answers[MSG.SESSION_CREATE] = async () => {
            await launch.wait;
            return new Error("no such agent");
        };
        const creating = failure(
            useSessionStore
                .getState()
                .createSession(
                    { taskId: "t1" },
                    "claude",
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    `${KEY}:right`,
                ),
        );
        await store().restore(KEY, "a");
        await until(() => useSessionStore.getState().activeTabByWorkspace[KEY] === "a");
        // Only the restored one: the pane places its new session itself.
        openOnBackend("b");
        await useTaskStore.getState().fetchTasks(BACKEND);
        expect(tabIds()).toEqual(["a"]);
        launch.release();
        expect(await creating).toBe("no such agent");
        await until(() => tabIds().length === 2);
    });

    it("leaves the new tab of a chat that came back before its close ended", async () => {
        openChat("other");
        openChat("a");
        const projects = gate();
        answers[MSG.PROJECT_LIST] = async () => {
            await projects.wait;
            answers[MSG.PROJECT_LIST] = undefined;
            return respond(MSG.PROJECT_LIST, {});
        };
        const closing = useSessionStore.getState().closeTab(KEY, "a");
        await until(() => !tabIds().includes("a"));
        restoreOnBackend("a");
        await useTaskStore.getState().fetchTasks(BACKEND);
        useSessionStore.getState().setActiveTab(KEY, "a");
        projects.release();
        await closing;
        expect(tabIds()).toEqual(["other", "a"]);
        expect(useSessionStore.getState().activeTabByWorkspace[KEY]).toBe("a");
    });

    it("closes the new tab of a chat that came back before its first close ended", async () => {
        openChat("a");
        const projects = gate();
        answers[MSG.PROJECT_LIST] = async () => {
            await projects.wait;
            answers[MSG.PROJECT_LIST] = undefined;
            return respond(MSG.PROJECT_LIST, {});
        };
        const first = useSessionStore.getState().closeTab(KEY, "a");
        await until(() => !tabIds().includes("a"));
        restoreOnBackend("a");
        await useTaskStore.getState().fetchTasks(BACKEND);
        noteSessionBackend("a", BACKEND);
        const second = useSessionStore.getState().closeTab(KEY, "a");
        projects.release();
        await Promise.all([first, second]);
        expect(sentTo(MSG.SESSION_CLOSE)).toHaveLength(2);
        expect(tabIds()).toEqual([]);
    });

    it("brings no unsent draft of an SDK chat back", async () => {
        const draftKey = makeSdkSessionKey(BACKEND, "a");
        history[KEY] = [chat("a")];
        useSdkSessionStore.getState().setDraft(draftKey, "unsent");
        await store().restore(KEY, "a");
        expect(useSdkSessionStore.getState().draftsBySession[draftKey]).toBeUndefined();
    });

    it("leaves a chat alone that another client has restored already", async () => {
        const draftKey = makeSdkSessionKey(BACKEND, "a");
        openChat("a");
        history[KEY] = [chat("a")];
        useSdkSessionStore.getState().setDraft(draftKey, "being typed");
        useMarkdownInputStore.getState().setBuffer("a", "being typed");
        await store().restore(KEY, "a");
        expect(useSdkSessionStore.getState().draftsBySession[draftKey]).toBe("being typed");
        expect(useMarkdownInputStore.getState().editors["a"]?.buffer).toBe("being typed");
    });

    it("brings no unsent draft back", async () => {
        const { setBuffer } = useMarkdownInputStore.getState();
        const draft = (id: string) => useMarkdownInputStore.getState().editors[id]?.buffer;
        history[KEY] = [chat("a")];
        setBuffer("a", "unsent");
        await store().restore(KEY, "a");
        expect(draft("a")).toBeUndefined();
        // Restored by another client, when this one saw only the close.
        setBuffer("a", "unsent");
        server.broadcast(MSG.SESSION_EXITED, { sessionId: "a", exitCode: 0 });
        await until(() => draft("a") === undefined);
    });

    it("closes a chat once, however often it is asked to", async () => {
        openChat("a");
        const { closeTab } = useSessionStore.getState();
        await Promise.all([closeTab(KEY, "a"), closeTab(KEY, "a")]);
        expect(sentTo(MSG.SESSION_CLOSE)).toHaveLength(1);
        expect(tabIds()).toEqual([]);
        await store().restoreLast(KEY);
        await until(() => tabIds().includes("a"));
        await useSessionStore.getState().closeTab(KEY, "a");
        expect(sentTo(MSG.SESSION_CLOSE)).toHaveLength(2);
    });

    it("opens a new tab for a chat that another client restores during its close", async () => {
        openChat("a");
        // The records never show it as gone.
        answers[MSG.SESSION_CLOSE] = () => {
            closeOnBackend("a");
            restoreOnBackend("a");
            // As the close's SESSION_EXITED does.
            forgetSession("a");
            return { success: true };
        };
        await useSessionStore.getState().closeTab(KEY, "a");
        // Its terminal has to go first: the restored agent counts its output anew.
        expect(tabIds()).toEqual([]);
        await until(() => tabIds().includes("a"));
    });

    it("gives a slow agent longer than an ordinary request", async () => {
        history[KEY] = [chat("a")];
        const timers = spyOn(globalThis, "setTimeout");
        try {
            await store().restore(KEY, "a");
            const delays = timers.mock.calls.map(([, delay]) => delay ?? 0);
            expect(Math.max(...delays)).toBeGreaterThanOrEqual(60_000);
        } finally {
            timers.mockRestore();
        }
    });

    it("sends one request while one is running", async () => {
        history[KEY] = [chat("a")];
        const answer = gate();
        answers[MSG.CLOSED_CHAT_RESTORE] = async () => {
            await answer.wait;
            return restoreOnBackend("a");
        };
        const both = [store().restore(KEY, "a"), store().restore(KEY, "a")];
        answer.release();
        await Promise.all(both);
        expect(restored()).toEqual(["a"]);
    });

    it("keeps a failure on the row until the next try", async () => {
        history[KEY] = [chat("a")];
        await store().fetch(KEY);
        answers[MSG.CLOSED_CHAT_RESTORE] = () => new Error("Owner is being removed");
        expect(await failure(store().restore(KEY, "a"))).toBe("Owner is being removed");
        expect(store().rows["a"]).toEqual({
            backendId: BACKEND,
            busy: false,
            error: "Owner is being removed",
        });
        expect(ids()).toEqual(["a"]);
        answers[MSG.CLOSED_CHAT_RESTORE] = undefined;
        await store().restore(KEY, "a");
        expect(store().rows["a"]).toBeUndefined();
    });

    it("leaves a chat that can't be restored in the list", async () => {
        history[KEY] = [chat("a")];
        await store().fetch(KEY);
        answers[MSG.CLOSED_CHAT_RESTORE] = () => {
            history[KEY] = [chat("a", { restorable: false, reason: "Folder gone" })];
            changed(KEY);
            return { sessionId: "a", outcome: "not-restorable", reason: "Folder gone" };
        };
        expect((await store().restore(KEY, "a"))?.outcome).toBe("not-restorable");
        await until(() => slice()?.chats[0]?.restorable === false);
        expect(store().rows["a"]).toBeUndefined();
    });

    it("waits for the chat's own close, which would take the new tab away", async () => {
        openChat("a");
        const records = gate();
        answers[MSG.TASK_LIST] = async () => {
            await records.wait;
            answers[MSG.TASK_LIST] = undefined;
            return respond(MSG.TASK_LIST, {});
        };
        const closing = useSessionStore.getState().closeTab(KEY, "a");
        await until(() => history[KEY]?.length === 1);
        const restoring = store().restore(KEY, "a");
        await Bun.sleep(20);
        expect(restored()).toEqual([]);
        records.release();
        await Promise.all([closing, restoring]);
        await until(() => useSessionStore.getState().activeTabByWorkspace[KEY] === "a");
    });
});

describe("remove", () => {
    it("deletes the chat for good", async () => {
        history[KEY] = [chat("a"), chat("b")];
        await store().fetch(KEY);
        await store().remove(KEY, "a");
        expect(ids()).toEqual(["b"]);
        expect(sentTo(MSG.CLOSED_CHAT_DELETE)[0]?.payload).toEqual({ sessionId: "a" });
    });

    it("rejects when the machine refuses, and keeps the chat", async () => {
        history[KEY] = [chat("a")];
        await store().fetch(KEY);
        answers[MSG.CLOSED_CHAT_DELETE] = () => new Error("No");
        expect(await failure(store().remove(KEY, "a"))).toBe("No");
        expect(ids()).toEqual(["a"]);
    });
});

describe("restoreLast", () => {
    /** The next close of a chat reaches history only once released. */
    function holdClose(): () => void {
        const held = gate();
        answers[MSG.SESSION_CLOSE] = async (payload) => {
            await held.wait;
            closeOnBackend((payload as { sessionId: string }).sessionId);
            return { success: true };
        };
        return held.release;
    }

    it.each([KEY, `${KEY}:right`])(
        "called while a close in %s is running, restores that chat and not an older one",
        async (paneKey) => {
            history[KEY] = [chat("older")];
            openChat("closing", paneKey);
            const release = holdClose();
            const closing = useSessionStore.getState().closeTab(paneKey, "closing");
            const restoring = store().restoreLast(KEY);
            await Bun.sleep(20);
            expect(restored()).toEqual([]);
            release();
            await Promise.all([closing, restoring]);
            expect(restored()).toEqual(["closing"]);
            await until(() => useSessionStore.getState().activeTabByWorkspace[KEY] === "closing");
        },
    );

    it("goes one further back with each call, also two quick ones", async () => {
        history[KEY] = [chat("newest"), chat("next"), chat("oldest")];
        await Promise.all([store().restoreLast(KEY), store().restoreLast(KEY)]);
        expect(restored()).toEqual(["newest", "next"]);
    });

    it("skips a chat that can't be restored", async () => {
        history[KEY] = [chat("gone", { restorable: false }), chat("next")];
        await store().restoreLast(KEY);
        expect(restored()).toEqual(["next"]);
    });

    it("hides a tab while it closes, and shows it again when it can't be closed", async () => {
        const state = () => useSessionStore.getState();
        openChat("stays");
        openChat("stuck");
        state().setActiveTab(KEY, "stuck");
        const held = gate();
        answers[MSG.SESSION_CLOSE] = async () => {
            await held.wait;
            return new Error("Could not close");
        };
        const closing = state().closeTab(KEY, "stuck");
        closing.catch(() => {});
        expect(state().closingTabs).toEqual({ stuck: true });
        expect(state().activeTabByWorkspace[KEY]).toBe("stays");
        // Such as by its notification.
        state().setActiveTab(KEY, "stuck");
        expect(state().activeTabByWorkspace[KEY]).toBe("stays");
        held.release();
        expect(await failure(closing)).toBe("Could not close");
        expect(state().closingTabs).toEqual({});
        expect(tabIds()).toEqual(["stays", "stuck"]);
        // What is in front by now stays there.
        expect(state().activeTabByWorkspace[KEY]).toBe("stays");
    });

    it("is not blocked by a close that fails", async () => {
        history[KEY] = [chat("a")];
        openChat("stuck");
        const held = gate();
        answers[MSG.SESSION_CLOSE] = async () => {
            await held.wait;
            return new Error("Could not close");
        };
        const closing = useSessionStore.getState().closeTab(KEY, "stuck");
        closing.catch(() => {});
        const restoring = store().restoreLast(KEY);
        held.release();
        expect(await failure(closing)).toBe("Could not close");
        await restoring;
        expect(restored()).toEqual(["a"]);
    });

    it("does not wait for a close in another workspace", async () => {
        history[KEY] = [chat("a")];
        openChat("elsewhere", "task:t2");
        const release = holdClose();
        const closing = useSessionStore.getState().closeTab("task:t2", "elsewhere");
        await store().restoreLast(KEY);
        expect(restored()).toEqual(["a"]);
        release();
        await closing;
    });

    it("does nothing without a chat to restore, and in the master workspace", async () => {
        await store().restoreLast(KEY);
        await store().restoreLast("master");
        expect(restored()).toEqual([]);
        expect(sentTo(MSG.CLOSED_CHAT_LIST)).toHaveLength(1);
    });

    it("says why nothing was restored, and works again after a failure", async () => {
        history[KEY] = [chat("a"), chat("b")];
        answers[MSG.CLOSED_CHAT_RESTORE] = () => ({
            sessionId: "a",
            outcome: "not-restorable",
            reason: "Folder gone",
        });
        expect(await failure(store().restoreLast(KEY))).toBe("Folder gone");
        answers[MSG.CLOSED_CHAT_LIST] = () =>
            new Error("No handler for message type: closed-chat:list");
        expect(await failure(store().restoreLast(KEY))).toBe(CLOSED_CHATS_OUTDATED);
        answers = {};
        await store().restoreLast(KEY);
        expect(restored()).toEqual(["a", "a"]);
    });
});
