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

const lists = (tasks: Task[]) => ({ initialLoaded: true, projects: [], tasks });

test("an exited session's transcript is dropped", () => {
    seed("a");
    seed("b");
    expect(forgetEndedSdkSessions(exit("a"), MACHINE_A, lists([]))).toEqual(["a"]);
    expect(cachedIds()).toEqual(["b"]);
});

test("backend ids are per machine, and an exit only drops that machine's session", () => {
    expect(mobileBackendId("m1")).toBe("mobile:m1");
    seed("a", MACHINE_A);
    seed("a", MACHINE_B);
    forgetEndedSdkSessions(exit("a"), MACHINE_B, lists([]));
    const remaining = Object.values(useSdkSessionStore.getState().sessions).map(
        (session) => session.backendId,
    );
    expect(remaining).toEqual([MACHINE_A]);
});

test("a chat that went into history without an exit, as when its task is archived, is dropped", () => {
    seed("closed");
    seed("open");
    seed("closed", MACHINE_B);
    useSdkSessionStore.getState().setDraft(makeSdkSessionKey(MACHINE_A, "closed"), "unsent");
    const event: WsEvent = { type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId: "t1" } };
    const after = lists([task("t1", []), task("t2", ["open"])]);
    expect(forgetEndedSdkSessions(event, MACHINE_A, after)).toEqual(["closed"]);
    expect(cachedIds()).toEqual(["open", "closed"]);
    expect(useSdkSessionStore.getState().draftsBySession).toEqual({});
});

test("the chats of a task are dropped when it leaves the list archived", () => {
    seed("a");
    const event: WsEvent = {
        type: MSG.TASK_UPDATED,
        payload: task("t1", ["a"], { status: "archived" }),
    };
    expect(forgetEndedSdkSessions(event, MACHINE_A, lists([]))).toEqual(["a"]);
});

test("nothing is dropped by other events, or before the lists are here", () => {
    seed("a");
    const events: WsEvent[] = [
        { type: MSG.SESSION_EXITED, payload: {} },
        // The first half of a move to another task looks like this.
        { type: MSG.TASK_UPDATED, payload: task("t1", []) },
    ];
    for (const event of events) {
        expect(forgetEndedSdkSessions(event, MACHINE_A, lists([]))).toEqual([]);
    }
    const closed: WsEvent = { type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId: "t1" } };
    const loading = { ...lists([]), initialLoaded: false };
    expect(forgetEndedSdkSessions(closed, MACHINE_A, loading)).toEqual([]);
    expect(cachedIds()).toEqual(["a"]);
});
