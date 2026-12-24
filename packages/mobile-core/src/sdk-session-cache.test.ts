import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG, type WsEvent } from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import { forgetEndedSdkSession, mobileBackendId } from "./sdk-session-cache";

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
                openSecretRequests: [],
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

test("an exited session's transcript is dropped", () => {
    seed("a");
    seed("b");
    expect(forgetEndedSdkSession(exit("a"), MACHINE_A)).toBe("a");
    expect(cachedIds()).toEqual(["b"]);
});

test("backend ids are per machine, and an exit only drops that machine's session", () => {
    expect(mobileBackendId("m1")).toBe("mobile:m1");
    seed("a", MACHINE_A);
    seed("a", MACHINE_B);
    forgetEndedSdkSession(exit("a"), MACHINE_B);
    const remaining = Object.values(useSdkSessionStore.getState().sessions).map(
        (session) => session.backendId,
    );
    expect(remaining).toEqual([MACHINE_A]);
});

test("a chat that went into history without an exit, as when its task is archived, is dropped", () => {
    seed("a");
    seed("b");
    useSdkSessionStore.getState().setDraft(makeSdkSessionKey(MACHINE_A, "a"), "unsent");
    const event: WsEvent = {
        type: MSG.CLOSED_CHATS_CHANGED,
        payload: { taskId: "t1", closedSessionId: "a" },
    };
    expect(forgetEndedSdkSession(event, MACHINE_A)).toBe("a");
    expect(cachedIds()).toEqual(["b"]);
    expect(useSdkSessionStore.getState().draftsBySession).toEqual({});
});

test("other events drop nothing", () => {
    seed("a");
    const events: WsEvent[] = [
        { type: MSG.SESSION_EXITED, payload: {} },
        { type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId: "t1" } },
        // A move takes the chat out of the first task before the second has it.
        { type: MSG.TASK_UPDATED, payload: { id: "t1", sessions: [] } },
    ];
    for (const event of events) expect(forgetEndedSdkSession(event, MACHINE_A)).toBeNull();
    expect(cachedIds()).toEqual(["a"]);
});
