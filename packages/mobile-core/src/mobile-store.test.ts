import { beforeEach, describe, expect, test } from "bun:test";
import { MSG, type ChangeStats, type Project, type Task } from "@taskflow/shared";
import { useMobileStore } from "./mobile-store";

const sampleStats: ChangeStats = {
    additions: 12,
    deletions: 4,
    fileCount: 3,
    branch: "tsk-11",
    ahead: 0,
    behind: 2,
    hasChanges: true,
    diffDisabled: false,
    commitDisabled: false,
};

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

const T1 = "2026-12-23T10:00:00.000Z";
const T2 = "2026-12-23T11:00:00.000Z";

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
            pendingKindBySession: { s1: "plan" },
            pendingSinceBySession: { s1: "2026-12-23T10:00:00.000Z" },
            sessionOutcomes: { s1: { id: "o1", at: null } },
            changeStats: { t1: sampleStats },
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
        expect(state.pendingKindBySession).toEqual({});
        expect(state.pendingSinceBySession).toEqual({});
        expect(state.sessionOutcomes).toEqual({});
        expect(state.changeStats).toEqual({});
        expect(state.loading).toBe(false);
        expect(state.initialLoaded).toBe(false);
        expect(state.loadError).toBeNull();
    });

    test("GIT_CHANGE_STATS stores stats and keeps key with null when cleared", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "t1", stats: sampleStats },
        });
        expect(useMobileStore.getState().changeStats).toEqual({ t1: sampleStats });

        applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "t1", stats: null },
        });
        expect("t1" in useMobileStore.getState().changeStats).toBe(true);
        expect(useMobileStore.getState().changeStats.t1).toBeNull();
    });

    test("drops cached task changeStats when a task worktree is disabled or fails (including reconnect)", async () => {
        const { applyEvent, upsertTask } = useMobileStore.getState();
        applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "p1", stats: sampleStats },
        });
        applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "t1", stats: sampleStats },
        });

        // Reconnect snapshot delivers t1 with worktree disabled (phone missed stats: null while offline).
        const transport = {
            sendRequest: <T>(type: string) => {
                if (type === MSG.PROJECT_LIST) return Promise.resolve({ projects: [project] } as T);
                if (type === MSG.TASK_LIST) return Promise.resolve({ tasks: [task] } as T);
                if (type === MSG.AGENTS_LIST) return Promise.resolve({ agents: [] } as T);
                if (type === MSG.SETTINGS_GET) return Promise.resolve(null as T);
                if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                    return Promise.resolve({ counts: {}, statuses: {}, kinds: {} } as T);
                }
                return Promise.resolve({} as T);
            },
            subscribeEvents: () => () => {},
        };
        await useMobileStore.getState().loadInitialData(transport);
        expect("t1" in useMobileStore.getState().changeStats).toBe(false);
        expect(useMobileStore.getState().changeStats.p1).toEqual(sampleStats);

        // Live upsert with a failed worktree also clears stale task stats.
        applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "t1", stats: sampleStats },
        });
        upsertTask({
            ...task,
            worktree: {
                enabled: true,
                path: null,
                branch: "tsk-11",
                pr: null,
                setupError: "init failed",
            },
        });
        expect("t1" in useMobileStore.getState().changeStats).toBe(false);
        expect(useMobileStore.getState().changeStats.p1).toEqual(sampleStats);
    });

    test("preserves replayed changeStats when a cached archived task is restored while offline", async () => {
        const archivedWorktreeTask: Task = {
            ...task,
            status: "archived",
            archivedAt: "2026-12-16T12:00:00Z",
            worktree: { enabled: true, path: "/wt/t1", branch: "tsk-11", pr: null },
        };
        const restoredTask: Task = {
            ...archivedWorktreeTask,
            status: "active",
            archivedAt: null,
        };
        // Phone cached t1 as archived before going offline; on reconnect, changeStats replays first.
        useMobileStore.setState({ archivedTasks: [archivedWorktreeTask] });
        useMobileStore.getState().applyEvent({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: "t1", stats: sampleStats },
        });
        // An unrelated TASK_UPDATED arriving before TASK_LIST must not drop t1's replayed stats.
        useMobileStore.getState().applyEvent({
            type: MSG.TASK_UPDATED,
            payload: { ...task, id: "t-other", title: "Unrelated update" },
        });
        expect(useMobileStore.getState().changeStats.t1).toEqual(sampleStats);

        const transport = {
            sendRequest: <T>(type: string) => {
                if (type === MSG.PROJECT_LIST) return Promise.resolve({ projects: [project] } as T);
                if (type === MSG.TASK_LIST) return Promise.resolve({ tasks: [restoredTask] } as T);
                if (type === MSG.AGENTS_LIST) return Promise.resolve({ agents: [] } as T);
                if (type === MSG.SETTINGS_GET) return Promise.resolve(null as T);
                if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                    return Promise.resolve({ counts: {}, statuses: {}, kinds: {} } as T);
                }
                return Promise.resolve({} as T);
            },
            subscribeEvents: () => () => {},
        };

        await useMobileStore.getState().loadInitialData(transport);
        expect(useMobileStore.getState().changeStats.t1).toEqual(sampleStats);
        expect(useMobileStore.getState().archivedTasks).toEqual([]);
    });

    test("SDK_PENDING_REQUESTS_CHANGED tracks pendingKindBySession and clears when count drops to 0", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s1", count: 1, kind: "plan" },
        });
        expect(useMobileStore.getState().pendingCountsBySession).toEqual({ s1: 1 });
        expect(useMobileStore.getState().pendingKindBySession).toEqual({ s1: "plan" });

        applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s1", count: 0 },
        });
        expect(useMobileStore.getState().pendingCountsBySession).toEqual({});
        expect(useMobileStore.getState().pendingKindBySession).toEqual({});
    });

    test("SDK_PENDING_REQUESTS_CHANGED keeps since when the oldest request waits", () => {
        const { applyEvent } = useMobileStore.getState();
        const change = (payload: { count: number; kind?: "plan"; since?: string }) => {
            applyEvent({
                type: MSG.SDK_PENDING_REQUESTS_CHANGED,
                payload: { sessionId: "s1", ...payload },
            });
            return useMobileStore.getState().pendingSinceBySession;
        };
        expect(change({ count: 2, kind: "plan", since: T1 })).toEqual({ s1: T1 });
        // The older request was answered: the time moves to the other one.
        expect(change({ count: 1, kind: "plan", since: T2 })).toEqual({ s1: T2 });
        // An older backend sends no time.
        expect(change({ count: 1, kind: "plan" })).toEqual({});
        expect(change({ count: 1, kind: "plan", since: T1 })).toEqual({ s1: T1 });
        expect(change({ count: 0 })).toEqual({});
    });

    test("SESSION_STATUS for a session with no SDK record is still stored (CLI pills)", () => {
        useMobileStore.getState().applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "cli-1", status: "attention", mode: "cli" },
        });
        expect(useMobileStore.getState().sessionStatuses).toEqual({ "cli-1": "attention" });
    });

    test("SESSION_EXITED drops the status, pending count, kind and time", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({ type: MSG.SESSION_STATUS, payload: { sessionId: "s1", status: "working" } });
        applyEvent({ type: MSG.SESSION_STATUS, payload: { sessionId: "s2", status: "working" } });
        applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s1", count: 1, kind: "approval", since: T1 },
        });
        expect(useMobileStore.getState().pendingCountsBySession).toEqual({ s1: 1 });
        expect(useMobileStore.getState().pendingKindBySession).toEqual({ s1: "approval" });
        expect(useMobileStore.getState().pendingSinceBySession).toEqual({ s1: T1 });

        applyEvent({ type: MSG.SESSION_EXITED, payload: { sessionId: "s1", exitCode: 0 } });
        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({ s2: "working" });
        expect(state.pendingCountsBySession).toEqual({});
        expect(state.pendingKindBySession).toEqual({});
        expect(state.pendingSinceBySession).toEqual({});
    });
});

describe("SDK session outcomes", () => {
    beforeEach(() => {
        useMobileStore.getState().reset();
    });

    test("SESSION_STATUS {status: null, outcome: null} removes both", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: "attention", mode: "sdk", outcome: "o1" },
        });
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: null, mode: "sdk", outcome: null },
        });
        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({});
        expect(state.sessionOutcomes).toEqual({});
    });

    test("SESSION_STATUS {status: attention, outcome: o1} stores both, with the time if sent", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: {
                sessionId: "s1",
                status: "attention",
                mode: "sdk",
                outcome: "o1",
                outcomeAt: T1,
            },
        });
        expect(useMobileStore.getState().sessionStatuses).toEqual({ s1: "attention" });
        expect(useMobileStore.getState().sessionOutcomes).toEqual({ s1: { id: "o1", at: T1 } });
        // An older backend sends no time.
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: "attention", mode: "sdk", outcome: "o2" },
        });
        expect(useMobileStore.getState().sessionOutcomes).toEqual({ s1: { id: "o2", at: null } });
    });

    test("an event without an outcome key leaves the outcome alone", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: "attention", mode: "sdk", outcome: "o1" },
        });
        applyEvent({ type: MSG.SESSION_STATUS, payload: { sessionId: "s1", status: "working" } });
        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({ s1: "working" });
        expect(state.sessionOutcomes).toEqual({ s1: { id: "o1", at: null } });
    });

    test("SESSION_EXITED drops the outcome", () => {
        const { applyEvent } = useMobileStore.getState();
        applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: "attention", mode: "sdk", outcome: "o1" },
        });
        applyEvent({ type: MSG.SESSION_EXITED, payload: { sessionId: "s1", exitCode: 0 } });
        expect(useMobileStore.getState().sessionOutcomes).toEqual({});
    });

    test("list seeding fills sessionOutcomes and a buffered event replayed after the list wins", async () => {
        let resolvePendingList: (value: unknown) => void = () => {
            throw new Error("SDK_PENDING_REQUESTS_LIST was not requested");
        };
        const transport = {
            sendRequest: <T>(type: string) => {
                if (type === MSG.PROJECT_LIST) return Promise.resolve({ projects: [project] } as T);
                if (type === MSG.TASK_LIST) return Promise.resolve({ tasks: [task] } as T);
                if (type === MSG.AGENTS_LIST) return Promise.resolve({ agents: [] } as T);
                if (type === MSG.SETTINGS_GET) return Promise.resolve(null as T);
                if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                    return new Promise<T>((resolve) => {
                        resolvePendingList = (v) => resolve(v as T);
                    });
                }
                return Promise.resolve({} as T);
            },
            subscribeEvents: () => () => {},
        };

        const loading = useMobileStore.getState().loadInitialData(transport);
        // s1's outcome was seen while the list was in flight.
        useMobileStore.getState().applyEvent({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: "s1", status: null, mode: "sdk", outcome: null },
        });

        resolvePendingList({
            counts: {},
            statuses: { s1: "attention", s2: "attention", s3: "attention" },
            kinds: {},
            outcomes: { s1: "o1", s2: "o2", s3: "o3" },
            outcomeTimes: { s1: T1, s2: T2 },
        });
        await loading;

        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({ s2: "attention", s3: "attention" });
        expect(state.sessionOutcomes).toEqual({
            s2: { id: "o2", at: T2 },
            s3: { id: "o3", at: null },
        });
    });
});

describe("loadInitialData", () => {
    test("seeds the pending kinds and times from SDK_PENDING_REQUESTS_LIST and replays buffered events", async () => {
        let resolvePendingList: (value: unknown) => void = () => {
            throw new Error("SDK_PENDING_REQUESTS_LIST was not requested");
        };
        const transport = {
            sendRequest: <T>(type: string) => {
                if (type === MSG.PROJECT_LIST) return Promise.resolve({ projects: [project] } as T);
                if (type === MSG.TASK_LIST) return Promise.resolve({ tasks: [task] } as T);
                if (type === MSG.AGENTS_LIST) return Promise.resolve({ agents: [] } as T);
                if (type === MSG.SETTINGS_GET) return Promise.resolve(null as T);
                if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                    return new Promise<T>((resolve) => {
                        resolvePendingList = (v) => resolve(v as T);
                    });
                }
                return Promise.resolve({} as T);
            },
            subscribeEvents: () => () => {},
        };

        const loading = useMobileStore.getState().loadInitialData(transport);
        // Buffer an event while SDK_PENDING_REQUESTS_LIST is in flight: s2 opens a question, s1 clears.
        useMobileStore.getState().applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s2", count: 1, kind: "question", since: T2 },
        });
        useMobileStore.getState().applyEvent({
            type: MSG.SDK_PENDING_REQUESTS_CHANGED,
            payload: { sessionId: "s1", count: 0 },
        });

        resolvePendingList({
            counts: { s1: 1, s3: 2 },
            statuses: { s1: "attention", s3: "attention" },
            kinds: { s1: "approval", s3: "plan" },
            since: { s1: T1, s3: T1 },
        });
        await loading;

        const state = useMobileStore.getState();
        expect(state.pendingCountsBySession).toEqual({ s2: 1, s3: 2 });
        expect(state.pendingKindBySession).toEqual({ s2: "question", s3: "plan" });
        expect(state.pendingSinceBySession).toEqual({ s2: T2, s3: T1 });
    });

    test("a chat answered or seen while this app was offline is gone after the reload", async () => {
        let pendingList: unknown = {
            counts: { asked: 1 },
            statuses: { asked: "attention", done: "attention" },
            kinds: { asked: "approval" },
            since: { asked: T1 },
            outcomes: { done: "o1" },
            outcomeTimes: { done: T2 },
        };
        const transport = {
            sendRequest: <T>(type: string) =>
                Promise.resolve((type === MSG.SDK_PENDING_REQUESTS_LIST ? pendingList : {}) as T),
            subscribeEvents: () => () => {},
        };
        await useMobileStore.getState().loadInitialData(transport);
        expect(useMobileStore.getState()).toMatchObject({
            pendingSinceBySession: { asked: T1 },
            sessionOutcomes: { done: { id: "o1", at: T2 } },
        });

        pendingList = { counts: {}, statuses: {}, kinds: {} };
        await useMobileStore.getState().loadInitialData(transport);
        const state = useMobileStore.getState();
        expect(state.sessionStatuses).toEqual({});
        expect(state.pendingCountsBySession).toEqual({});
        expect(state.pendingKindBySession).toEqual({});
        expect(state.pendingSinceBySession).toEqual({});
        expect(state.sessionOutcomes).toEqual({});
    });

    test("sets loadError when PROJECT_LIST fails, and a second load clears it and fills projects", async () => {
        let failProjects = true;
        const transport = {
            sendRequest: <T>(type: string) => {
                if (type === MSG.PROJECT_LIST) {
                    return failProjects
                        ? Promise.reject(new Error("project list timeout"))
                        : Promise.resolve({ projects: [project] } as T);
                }
                if (type === MSG.TASK_LIST) return Promise.resolve({ tasks: [task] } as T);
                if (type === MSG.AGENTS_LIST) return Promise.resolve({ agents: [] } as T);
                if (type === MSG.SETTINGS_GET) return Promise.resolve(null as T);
                if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                    return Promise.resolve({ counts: {}, statuses: {}, kinds: {} } as T);
                }
                return Promise.resolve({} as T);
            },
            subscribeEvents: () => () => {},
        };

        await useMobileStore.getState().loadInitialData(transport);
        expect(useMobileStore.getState().loadError).toBe("project list timeout");
        expect(useMobileStore.getState().loading).toBe(false);
        expect(useMobileStore.getState().projects).toEqual([]);

        failProjects = false;
        await useMobileStore.getState().loadInitialData(transport);
        expect(useMobileStore.getState().loadError).toBeNull();
        expect(useMobileStore.getState().initialLoaded).toBe(true);
        expect(useMobileStore.getState().projects).toEqual([project]);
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
