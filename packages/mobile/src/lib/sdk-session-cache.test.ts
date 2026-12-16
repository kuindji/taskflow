import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG, type Project, type Task } from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui";
import { MOBILE_BACKEND_ID, forgetExitedSdkSession, pruneSdkSessions } from "./sdk-session-cache";

beforeEach(() => {
    useSdkSessionStore.getState().clearBackend(MOBILE_BACKEND_ID);
});

afterEach(() => {
    useSdkSessionStore.getState().clearBackend(MOBILE_BACKEND_ID);
});

function seed(sessionId: string) {
    useSdkSessionStore.setState((state) => ({
        sessions: {
            ...state.sessions,
            [makeSdkSessionKey(MOBILE_BACKEND_ID, sessionId)]: {
                backendId: MOBILE_BACKEND_ID,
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
            },
        },
    }));
}

const cachedIds = () =>
    Object.values(useSdkSessionStore.getState().sessions).map((s) => s.sessionId);

test("an exited session's transcript is dropped", () => {
    seed("a");
    seed("b");
    forgetExitedSdkSession({ type: MSG.SESSION_EXITED, payload: { sessionId: "a", exitCode: 0 } });
    forgetExitedSdkSession({ type: MSG.TASK_UPDATED, payload: { id: "b" } });
    expect(cachedIds()).toEqual(["b"]);
});

test("sessions no task or project lists any more are pruned", () => {
    seed("kept-task");
    seed("kept-project");
    seed("gone");
    const sessionRef = (id: string) => ({
        id,
        type: "claude" as const,
        label: "Claude",
        createdAt: "2026-12-16T00:00:00.000Z",
    });
    pruneSdkSessions(
        [{ sessions: [sessionRef("kept-task")] } as Task],
        [{ sessions: [sessionRef("kept-project")] } as Project],
    );
    expect(cachedIds().sort()).toEqual(["kept-project", "kept-task"]);
});
