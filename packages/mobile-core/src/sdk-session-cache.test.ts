import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import { forgetExitedSdkSession, mobileBackendId } from "./sdk-session-cache";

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

test("an exited session's transcript is dropped", () => {
    seed("a");
    seed("b");
    forgetExitedSdkSession(
        { type: MSG.SESSION_EXITED, payload: { sessionId: "a", exitCode: 0 } },
        MACHINE_A,
    );
    forgetExitedSdkSession({ type: MSG.TASK_UPDATED, payload: { id: "b" } }, MACHINE_A);
    expect(cachedIds()).toEqual(["b"]);
});

test("backend ids are per machine, and an exit only drops that machine's session", () => {
    expect(mobileBackendId("m1")).toBe("mobile:m1");
    seed("a", MACHINE_A);
    seed("a", MACHINE_B);
    forgetExitedSdkSession(
        { type: MSG.SESSION_EXITED, payload: { sessionId: "a", exitCode: 0 } },
        MACHINE_B,
    );
    const remaining = Object.values(useSdkSessionStore.getState().sessions).map(
        (session) => session.backendId,
    );
    expect(remaining).toEqual([MACHINE_A]);
});

test("it returns the exited session's id, null for other events", () => {
    expect(
        forgetExitedSdkSession(
            { type: MSG.SESSION_EXITED, payload: { sessionId: "a", exitCode: 0 } },
            MACHINE_A,
        ),
    ).toBe("a");
    expect(forgetExitedSdkSession({ type: MSG.SESSION_EXITED, payload: {} }, MACHINE_A)).toBeNull();
    expect(
        forgetExitedSdkSession({ type: MSG.TASK_UPDATED, payload: { sessionId: "a" } }, MACHINE_A),
    ).toBeNull();
});
