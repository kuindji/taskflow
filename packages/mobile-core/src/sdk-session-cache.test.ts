import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG, type Task, type WsEvent } from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import { forgetEndedSdkSessions, mobileBackendId } from "./sdk-session-cache";

const MACHINE_A = mobileBackendId("machine-a");
const MACHINE_B = mobileBackendId("machine-b");

function clear() {
    useSdkSessionStore.getState().clearBackend(MACHINE_A);
    useSdkSessionStore.getState().clearBackend(MACHINE_B);
}

beforeEach(clear);
afterEach(clear);

function seed(sessionId: string, backendId = MACHINE_A) {
    useSdkSessionStore.setState((state) => ({
        sessions: {
            ...state.sessions,
            [makeSdkSessionKey(backendId, sessionId)]: {
                backendId,
                sessionId,
                connectionState: "ready",
                generation: "g",
                snapshotEpoch: 1,
                lastSequence: 0,
                hasMoreHistory: false,
                loadingHistory: false,
                snapshotMeta: { state: "idle", turnStatus: null, activeTurnId: null },
                itemOrder: [],
                itemsById: {},
                itemDetailLoading: {},
                fileSearchFullOutputByItemId: {},
                fileSearchStreamOutputByItemId: {},
                pendingRequests: [],
                queuedPrompts: [],
                queueHeld: false,
                queueRevision: 0,
                optimisticQueuedPrompts: [],
            },
        },
    }));
}

const cachedIds = () =>
    Object.values(useSdkSessionStore.getState().sessions).map((s) => s.sessionId);

const exit = (sessionId: string): WsEvent => ({
    type: MSG.SESSION_EXITED,
    payload: { sessionId, exitCode: 0 },
});

function task(id: string, sessionIds: string[], more: Partial<Task> = {}): Task {
    return {
        id,
        title: id,
        description: "",
        status: "active",
        projectId: "p1",
        sessions: sessionIds.map((sessionId) => ({
            id: sessionId,
            type: "claude",
            label: "Claude",
            mode: "sdk",
            createdAt: "2026-12-23T00:00:00Z",
        })),
        logs: [],
        attributes: [],
        createdAt: "2026-12-23T00:00:00Z",
        updatedAt: "2026-12-23T00:00:00Z",
        archivedAt: null,
        ...more,
    } as Task;
}

test("an exited session's transcript is dropped", () => {
    seed("a");
    seed("b");
    expect(forgetEndedSdkSessions(exit("a"), MACHINE_A, [])).toEqual(["a"]);
    expect(cachedIds()).toEqual(["b"]);
});

test("backend ids are per machine, and an exit only drops that machine's session", () => {
    expect(mobileBackendId("m1")).toBe("mobile:m1");
    seed("a", MACHINE_A);
    seed("a", MACHINE_B);
    forgetEndedSdkSessions(exit("a"), MACHINE_B, []);
    const remaining = Object.values(useSdkSessionStore.getState().sessions).map(
        (session) => session.backendId,
    );
    expect(remaining).toEqual([MACHINE_A]);
});

test("archiving a task ends its chats and its subtasks', which no exit tells", () => {
    const tasks = [
        task("t1", ["a", "b"]),
        task("sub", ["c"], { parentId: "t1" }),
        task("t2", ["d"]),
    ];
    for (const id of ["a", "b", "c", "d"]) seed(id);
    const archived = task("t1", [], { status: "archived" });
    expect(
        forgetEndedSdkSessions({ type: MSG.TASK_UPDATED, payload: archived }, MACHINE_A, tasks),
    ).toEqual(["a", "b", "c"]);
    expect(cachedIds()).toEqual(["d"]);
});

test("other events end no chat", () => {
    seed("a");
    const tasks = [task("t1", ["a"])];
    const events: WsEvent[] = [
        { type: MSG.SESSION_EXITED, payload: {} },
        { type: MSG.TASK_UPDATED, payload: { sessionId: "a" } },
        { type: MSG.TASK_UPDATED, payload: task("t1", ["a"], { title: "renamed" }) },
        { type: MSG.TASK_UPDATED, payload: task("t1", []) },
    ];
    for (const event of events) {
        expect(forgetEndedSdkSessions(event, MACHINE_A, tasks)).toEqual([]);
    }
    expect(cachedIds()).toEqual(["a"]);
});
