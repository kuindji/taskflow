import { beforeEach, describe, expect, test } from "bun:test";
import { MSG, type Project, type Task } from "@taskflow/shared";
import { useMobileStore } from "./mobile-store";

const project: Project = {
    id: "p1",
    name: "Taskflow",
    path: "/src/taskflow",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-16T00:00:00Z",
};
const task: Task = {
    id: "t1",
    projectId: "p1",
    title: "Fix it",
    description: "Fix it",
    notes: "",
    worktree: { enabled: false, path: null, branch: null, pr: null },
    sessions: [],
    attributes: [],
    createdAt: "2026-12-16T00:00:00Z",
    status: "active",
    archivedAt: null,
    pinned: false,
};

beforeEach(() => {
    useMobileStore.getState().reset();
});

describe("useMobileStore", () => {
    test("reset() empties every collection and clears initialLoaded", () => {
        useMobileStore.setState({
            projects: [project],
            tasks: [task],
            archivedTasks: [task],
            agents: [{ type: "claude", available: true, path: "/bin/claude", version: "1.0.0" }],
            sessionStatuses: { s1: "working" },
            pendingCountsBySession: { s1: 2 },
            loading: true,
            initialLoaded: true,
            loadError: "boom",
        });

        useMobileStore.getState().reset();
        const state = useMobileStore.getState();
        expect(state.projects).toEqual([]);
        expect(state.tasks).toEqual([]);
        expect(state.archivedTasks).toEqual([]);
        expect(state.agents).toEqual([]);
        expect(state.settings).toBeNull();
        expect(state.sessionStatuses).toEqual({});
        expect(state.pendingCountsBySession).toEqual({});
        expect(state.loading).toBe(false);
        expect(state.initialLoaded).toBe(false);
        expect(state.loadError).toBeNull();
    });

    test("SESSION_STATUS for a session with no SDK record is still stored (CLI pills)", () => {
        useMobileStore.getState().applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "cli-1", status: "attention", mode: "cli" },
        });
        expect(useMobileStore.getState().sessionStatuses).toEqual({ "cli-1": "attention" });
    });

    test("SESSION_EXITED drops the status and the pending count", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({ type: MSG.SESSION_STATUS, payload: { sessionId: "s1", status: "working" } });
        applyEvent({ type: MSG.SESSION_STATUS, payload: { sessionId: "s2", status: "working" } });
        applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s1", count: 1 },
        });
        expect(useMobileStore.getState().pendingCountsBySession).toEqual({ s1: 1 });

        applyEvent({ type: MSG.SESSION_EXITED, payload: { sessionId: "s1", exitCode: 0 } });
        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({ s2: "working" });
        expect(state.pendingCountsBySession).toEqual({});
    });
});

describe("loadArchivedTasks", () => {
    test("resolves true on success and stores the list", async () => {
        const transport = {
            sendRequest: <T>() => Promise.resolve({ tasks: [task] } as T),
            subscribeEvents: () => () => {},
        };
        expect(await useMobileStore.getState().loadArchivedTasks(transport)).toBe(true);
        expect(useMobileStore.getState().archivedTasks).toEqual([task]);
    });

    test("resolves false when the request fails", async () => {
        const transport = {
            sendRequest: () => Promise.reject(new Error("not ready")),
            subscribeEvents: () => () => {},
        };
        expect(await useMobileStore.getState().loadArchivedTasks(transport)).toBe(false);
    });
});
