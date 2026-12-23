import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionRef, Task } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { notifyBackendReady } from "@/lib/backend-ready";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { createSessionTab } from "./session-helpers";
import { useSessionStore } from "./session-store";
import { syncOwnerTabs } from "./session-sync";
import { resetBackend } from "./store-reset";

function makeSdkSession(id: string, overrides: Partial<SessionRef> = {}): SessionRef {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: "Claude SDK",
        cwd: "/repo/app",
        createdAt: "2026-12-13T00:00:00.000Z",
        state: "live",
        ...overrides,
    };
}

function makeTask(id: string, sessions: SessionRef[]): Task {
    return {
        id,
        projectId: "p1",
        title: id,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: "2026-12-13T00:00:00.000Z",
        status: "active",
        archivedAt: null,
        pinned: false,
    };
}

async function until(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error("timed out waiting for store condition");
        await Bun.sleep(10);
    }
}

const servers: TestServer[] = [];

beforeEach(() => {
    useSessionStore.setState({
        tabsByWorkspace: {},
        activeTabByWorkspace: {},
        sessionStatus: {},
        pendingRequestsBySession: {},
        sdkOutcomes: {},
    });
});

afterEach(() => {
    for (const id of ["a", "b"]) {
        closeConnection(id, "detach");
        resetBackend(id);
    }
    servers.splice(0).forEach((server) => server.stop());
});

describe("syncOwnerTabs SDK sessionMode", () => {
    test("round-trips sessionMode and preserves reference equality when unchanged", () => {
        const sdk = makeSdkSession("sdk-1");
        const first = syncOwnerTabs({
            owners: [{ id: "t1", sessions: [sdk] }],
            keyPrefix: "task:",
            getWorkspaceKey: (id) => `task:${id}`,
            ownedWorkspaceKeys: new Set(["task:t1"]),
            tabsByWorkspace: {},
            activeTabByWorkspace: {},
            pendingSessionCreates: new Set<string>(),
            restoringChats: new Set<string>(),
        });

        expect(first.tabsByWorkspace["task:t1"]?.[0]?.sessionMode).toBe("sdk");

        const second = syncOwnerTabs({
            owners: [{ id: "t1", sessions: [sdk] }],
            keyPrefix: "task:",
            getWorkspaceKey: (id) => `task:${id}`,
            ownedWorkspaceKeys: new Set(["task:t1"]),
            tabsByWorkspace: first.tabsByWorkspace,
            activeTabByWorkspace: first.activeTabByWorkspace,
            pendingSessionCreates: new Set<string>(),
            restoringChats: new Set<string>(),
        });

        expect(second.tabsByWorkspace).toBe(first.tabsByWorkspace);
        expect(second.tabsByWorkspace["task:t1"]).toBe(first.tabsByWorkspace["task:t1"]);

        const switched = syncOwnerTabs({
            owners: [{ id: "t1", sessions: [{ ...sdk, mode: "cli" }] }],
            keyPrefix: "task:",
            getWorkspaceKey: (id) => `task:${id}`,
            ownedWorkspaceKeys: new Set(["task:t1"]),
            tabsByWorkspace: first.tabsByWorkspace,
            activeTabByWorkspace: first.activeTabByWorkspace,
            pendingSessionCreates: new Set<string>(),
            restoringChats: new Set<string>(),
        });

        expect(switched.tabsByWorkspace["task:t1"]?.[0]?.sessionMode).toBe("cli");
        expect(switched.tabsByWorkspace["task:t1"]).not.toBe(first.tabsByWorkspace["task:t1"]);
    });

    test("createSessionTab copies session.mode onto tab.sessionMode", () => {
        const tab = createSessionTab(makeSdkSession("sdk-2"));
        expect(tab.sessionMode).toBe("sdk");
        expect(tab.cwd).toBe("/repo/app");
    });
});

describe("session-store SDK lifecycle", () => {
    test("optimistic createSession sets sessionMode immediately from SessionCreateResponse.mode", async () => {
        const receivedPayloads: unknown[] = [];
        const fetchTasksGate = Promise.withResolvers<undefined>();
        const server = startTestServer("A", async (type, payload) => {
            if (type === MSG.SESSION_CREATE) {
                receivedPayloads.push(payload);
                return { sessionId: "sdk-created", mode: "sdk" };
            }
            if (type === MSG.TASK_LIST) {
                await fetchTasksGate.promise;
                return { tasks: [makeTask("t1", [makeSdkSession("sdk-created")])] };
            }
            return {};
        });
        servers.push(server);
        await openConnection("a", server.origin);
        setPrimary("a");

        // Call createSession without explicit mode (simulating Stage 2 defaultSessionMode="sdk").
        const creating = useSessionStore
            .getState()
            .createSession({ taskId: "t1", backendId: "a" }, "claude", "Claude");

        await until(() => (useSessionStore.getState().tabsByWorkspace["task:t1"]?.length ?? 0) > 0);
        // Even before TASK_LIST refetch resolves, the optimistic tab has sessionMode === "sdk".
        expect(useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0]?.sessionMode).toBe("sdk");

        fetchTasksGate.resolve(undefined);
        const createdId = await creating;
        expect(createdId).toBe("sdk-created");

        // Explicit mode parameter is forwarded in MSG.SESSION_CREATE payload.
        await useSessionStore
            .getState()
            .createSession(
                { taskId: "t1", backendId: "a" },
                "codex",
                "Codex",
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                "sdk",
            );
        expect(receivedPayloads[1]).toMatchObject({ taskId: "t1", type: "codex", mode: "sdk" });
    });

    test("MSG.SESSION_STATUS with mode=sdk updates status directly and bypasses 3s PTY inactivity timer", async () => {
        const server = startTestServer("A");
        servers.push(server);
        await openConnection("a", server.origin);

        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-live",
            status: "working",
            mode: "sdk",
        });
        await until(() => useSessionStore.getState().sessionStatus["sdk-live"] === "working");

        // Past the 3 s PTY inactivity debounce — SDK session must remain "working", not settle to "attention".
        await Bun.sleep(3300);
        expect(useSessionStore.getState().sessionStatus["sdk-live"]).toBe("working");

        // Explicit attention status still applies immediately.
        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-live",
            status: "attention",
            mode: "sdk",
        });
        await until(() => useSessionStore.getState().sessionStatus["sdk-live"] === "attention");
    }, 10_000);

    test("pendingRequestsBySession and SDK statuses reconcile on backend ready, update live, and reset per backendId", async () => {
        let countsA: Record<string, number> = { "sdk-a1": 2 };
        let statusesA: Record<string, "working" | "attention" | "initializing"> = {
            "sdk-a1": "attention",
            "sdk-a-run": "working",
        };
        const serverA = startTestServer("A", (type) => {
            if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                return { counts: countsA, statuses: statusesA };
            }
            return {};
        });
        const serverB = startTestServer("B", (type) => {
            if (type === MSG.SDK_PENDING_REQUESTS_LIST) {
                return { counts: { "sdk-b1": 1 }, statuses: { "sdk-b1": "attention" } };
            }
            return {};
        });
        servers.push(serverA, serverB);
        await openConnection("a", serverA.origin);
        await openConnection("b", serverB.origin);

        notifyBackendReady("a");
        notifyBackendReady("b");

        await until(
            () =>
                useSessionStore.getState().pendingRequestsBySession["sdk-a1"]?.count === 2 &&
                useSessionStore.getState().pendingRequestsBySession["sdk-b1"]?.count === 1 &&
                useSessionStore.getState().sessionStatus["sdk-a-run"] === "working",
        );

        expect(useSessionStore.getState().pendingRequestsBySession).toEqual({
            "sdk-a1": { backendId: "a", count: 2 },
            "sdk-b1": { backendId: "b", count: 1 },
        });
        expect(useSessionStore.getState().sessionStatus).toEqual({
            "sdk-a1": "attention",
            "sdk-a-run": "working",
            "sdk-b1": "attention",
        });

        // Live event updates count for backend A and removes entry when count drops to 0.
        serverA.broadcast(MSG.SDK_PENDING_REQUESTS_CHANGED, { sessionId: "sdk-a2", count: 3 });
        await until(
            () => useSessionStore.getState().pendingRequestsBySession["sdk-a2"]?.count === 3,
        );
        serverA.broadcast(MSG.SDK_PENDING_REQUESTS_CHANGED, { sessionId: "sdk-a1", count: 0 });
        await until(() => !("sdk-a1" in useSessionStore.getState().pendingRequestsBySession));

        // Reconnect reconciles authoritative counts and statuses for backend A without touching backend B.
        countsA = { "sdk-a3": 1 };
        statusesA = { "sdk-a3": "attention" };
        notifyBackendReady("a");
        await until(
            () =>
                useSessionStore.getState().pendingRequestsBySession["sdk-a3"]?.count === 1 &&
                !("sdk-a2" in useSessionStore.getState().pendingRequestsBySession) &&
                !("sdk-a-run" in useSessionStore.getState().sessionStatus),
        );
        expect(useSessionStore.getState().pendingRequestsBySession).toEqual({
            "sdk-a3": { backendId: "a", count: 1 },
            "sdk-b1": { backendId: "b", count: 1 },
        });
        expect(useSessionStore.getState().sessionStatus).toEqual({
            "sdk-a3": "attention",
            "sdk-b1": "attention",
        });

        // Detaching backend A drops only A's entries and keeps B's entries.
        resetBackend("a");
        expect(useSessionStore.getState().pendingRequestsBySession).toEqual({
            "sdk-b1": { backendId: "b", count: 1 },
        });
        expect(useSessionStore.getState().sessionStatus).toEqual({
            "sdk-b1": "attention",
        });

        // SESSION_EXITED cleans up pending count for that session.
        serverB.broadcast(MSG.SESSION_EXITED, { sessionId: "sdk-b1", exitCode: 0 });
        await until(() => !("sdk-b1" in useSessionStore.getState().pendingRequestsBySession));
    });

    test("setActiveTab preserves SDK attention status while still clearing CLI attention", () => {
        const sdkTab = createSessionTab(makeSdkSession("sdk-attn"));
        const cliTab = createSessionTab({
            ...makeSdkSession("cli-attn"),
            mode: "cli",
            label: "Claude CLI",
        });

        useSessionStore.setState({
            tabsByWorkspace: { "task:t1": [sdkTab, cliTab] },
            activeTabByWorkspace: { "task:t1": cliTab.id },
            sessionStatus: { "sdk-attn": "attention", "cli-attn": "attention" },
            pendingRequestsBySession: { "sdk-attn": { backendId: "a", count: 1 } },
        });

        useSessionStore.getState().setActiveTab("task:t1", sdkTab.id);
        expect(useSessionStore.getState().sessionStatus["sdk-attn"]).toBe("attention");

        useSessionStore.getState().setActiveTab("task:t1", cliTab.id);
        expect(useSessionStore.getState().sessionStatus["cli-attn"]).toBeUndefined();
    });

    test("moving an SDK session between owners preserves status and pending count while SESSION_EXITED clears both", async () => {
        const server = startTestServer("A");
        servers.push(server);
        await openConnection("a", server.origin);

        const sdk = makeSdkSession("sdk-move");
        useSessionStore.getState().syncWithTasks("a", [makeTask("t1", [sdk])]);
        useSessionStore.getState().setSessionStatus("sdk-move", "attention");
        useSessionStore.getState().setPendingRequestCount("a", "sdk-move", 1);

        // Source owner update arrives before destination owner update during MSG.SESSION_MOVE.
        useSessionStore.getState().syncWithTasks("a", [makeTask("t1", [])]);
        expect(useSessionStore.getState().sessionStatus["sdk-move"]).toBe("attention");
        expect(useSessionStore.getState().pendingRequestsBySession["sdk-move"]).toEqual({
            backendId: "a",
            count: 1,
        });

        useSessionStore.getState().syncWithProjects("a", [{ id: "p1", sessions: [sdk] }]);
        expect(useSessionStore.getState().tabsByWorkspace["project:p1"]?.[0]?.sessionId).toBe(
            "sdk-move",
        );
        expect(useSessionStore.getState().sessionStatus["sdk-move"]).toBe("attention");
        expect(useSessionStore.getState().pendingRequestsBySession["sdk-move"]?.count).toBe(1);

        // Explicit close from any client emits MSG.SESSION_EXITED, clearing desktop status & pending count.
        server.broadcast(MSG.SESSION_EXITED, { sessionId: "sdk-move", exitCode: 0 });
        await until(
            () =>
                useSessionStore.getState().sessionStatus["sdk-move"] === undefined &&
                useSessionStore.getState().pendingRequestsBySession["sdk-move"] === undefined,
        );
    });

    test("SESSION_STATUS carries the SDK outcome and a null status clears both", async () => {
        const server = startTestServer("A");
        servers.push(server);
        await openConnection("a", server.origin);

        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-o",
            status: "attention",
            mode: "sdk",
            outcome: "o1",
        });
        await until(() => useSessionStore.getState().sdkOutcomes["sdk-o"] === "o1");
        expect(useSessionStore.getState().sessionStatus["sdk-o"]).toBe("attention");

        // An older backend sends no outcome key: the outcome stays.
        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-o",
            status: "working",
            mode: "sdk",
        });
        await until(() => useSessionStore.getState().sessionStatus["sdk-o"] === "working");
        expect(useSessionStore.getState().sdkOutcomes["sdk-o"]).toBe("o1");

        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-o",
            status: null,
            mode: "sdk",
            outcome: null,
        });
        await until(() => !("sdk-o" in useSessionStore.getState().sessionStatus));
        expect(useSessionStore.getState().sdkOutcomes).toEqual({});
    });

    test("fetchPendingRequests seeds SDK outcomes and drops untracked SDK sessions", async () => {
        const server = startTestServer("A", (type) =>
            type === MSG.SDK_PENDING_REQUESTS_LIST
                ? {
                      counts: {},
                      statuses: { "sdk-seen": "working", "sdk-new": "attention" },
                      outcomes: { "sdk-new": "o2" },
                  }
                : {},
        );
        servers.push(server);
        await openConnection("a", server.origin);
        useSessionStore
            .getState()
            .syncWithTasks("a", [
                makeTask("t1", [makeSdkSession("sdk-gone"), makeSdkSession("sdk-seen")]),
            ]);
        useSessionStore.setState({
            sessionStatus: { "sdk-gone": "attention", "sdk-seen": "attention" },
            sdkOutcomes: { "sdk-gone": "o0", "sdk-seen": "o1", "other-backend": "x" },
        });

        await useSessionStore.getState().fetchPendingRequests("a");

        expect(useSessionStore.getState().sessionStatus).toEqual({
            "sdk-seen": "working",
            "sdk-new": "attention",
        });
        expect(useSessionStore.getState().sdkOutcomes).toEqual({
            "other-backend": "x",
            "sdk-new": "o2",
        });
    });

    test("a list without a live-reported SDK session clears its status with its outcome", async () => {
        const server = startTestServer("A", (type) =>
            type === MSG.SDK_PENDING_REQUESTS_LIST
                ? { counts: {}, statuses: {}, outcomes: {} }
                : {},
        );
        servers.push(server);
        await openConnection("a", server.origin);
        // No tab and no earlier list: only the live event knows the session.
        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-tabless",
            status: "attention",
            mode: "sdk",
            outcome: "o1",
        });
        await until(() => useSessionStore.getState().sdkOutcomes["sdk-tabless"] === "o1");

        await useSessionStore.getState().fetchPendingRequests("a");

        expect(useSessionStore.getState().sessionStatus["sdk-tabless"]).toBeUndefined();
        expect(useSessionStore.getState().sdkOutcomes["sdk-tabless"]).toBeUndefined();
    });

    test("a list without a tabless SDK session clears its input-era attention (no outcome)", async () => {
        const server = startTestServer("A", (type) =>
            type === MSG.SDK_PENDING_REQUESTS_LIST
                ? { counts: {}, statuses: {}, outcomes: {} }
                : {},
        );
        servers.push(server);
        await openConnection("a", server.origin);
        // A secondary machine's master session with an open approval: attention, no outcome.
        server.broadcast(MSG.SESSION_STATUS, {
            sessionId: "sdk-master-approval",
            status: "attention",
            mode: "sdk",
            outcome: null,
        });
        await until(
            () => useSessionStore.getState().sessionStatus["sdk-master-approval"] === "attention",
        );

        // Answered and seen while this renderer was away: the next list omits it.
        await useSessionStore.getState().fetchPendingRequests("a");

        expect(useSessionStore.getState().sessionStatus["sdk-master-approval"]).toBeUndefined();
    });

    test("getTaskStatus shows an SDK tab with open requests as input, above attention", () => {
        const sdkTab = createSessionTab(makeSdkSession("sdk-in"));
        const cliTab = createSessionTab({ ...makeSdkSession("cli-at"), mode: "cli" });
        useSessionStore.setState({
            tabsByWorkspace: { "task:t1": [cliTab, sdkTab] },
            sessionStatus: { "sdk-in": "attention", "cli-at": "attention" },
        });
        expect(useSessionStore.getState().getTaskStatus("t1")).toBe("attention");

        useSessionStore.getState().setPendingRequestCount("a", "sdk-in", 1);
        expect(useSessionStore.getState().getTaskStatus("t1")).toBe("input");

        // The right split pane counts too.
        useSessionStore.setState({
            tabsByWorkspace: { "task:t1": [cliTab], "task:t1:right": [sdkTab] },
            sessionStatus: { "sdk-in": "attention", "cli-at": "working" },
        });
        expect(useSessionStore.getState().getTaskStatus("t1")).toBe("input");

        // A CLI session never shows input, whatever its count.
        useSessionStore.setState({
            tabsByWorkspace: { "task:t1": [cliTab] },
            sessionStatus: { "cli-at": "attention" },
            pendingRequestsBySession: { "cli-at": { backendId: "a", count: 2 } },
        });
        expect(useSessionStore.getState().getTaskStatus("t1")).toBe("attention");
    });
});

describe("restoreError", () => {
    const sync = (session: SessionRef) =>
        useSessionStore.getState().syncWithTasks("machine", [makeTask("t1", [session])]);
    const tab = () => useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0];

    test("follows the record: set by a restore, gone once the chat resumes", () => {
        const failed = makeSdkSession("s1", { state: "interrupted", restoreError: "Folder gone" });
        expect(createSessionTab(failed).restoreError).toBe("Folder gone");

        sync(makeSdkSession("s1", { state: "interrupted" }));
        expect(tab()?.restoreError).toBeUndefined();
        sync(failed);
        expect(tab()?.restoreError).toBe("Folder gone");
        const before = tab();
        sync(failed);
        expect(tab()).toBe(before);
        sync(makeSdkSession("s1"));
        expect(tab()?.restoreError).toBeUndefined();
    });
});

describe("notifications", () => {
    test("follow the record, in a task and in the master workspace", () => {
        const on = makeSdkSession("s1", { notifications: "on" });
        expect(createSessionTab(on).notifications).toBe("on");

        const store = useSessionStore.getState();
        const syncs: Array<[string, (session: SessionRef) => void]> = [
            ["task:t1", (session) => store.syncWithTasks("machine", [makeTask("t1", [session])])],
            ["master", (session) => store.syncWithMasterSessions("machine", [session])],
        ];
        for (const [workspaceKey, sync] of syncs) {
            const tab = () => useSessionStore.getState().tabsByWorkspace[workspaceKey]?.[0];
            sync(makeSdkSession("s1"));
            expect(tab()?.notifications).toBeUndefined();
            sync(on);
            expect(tab()?.notifications).toBe("on");
            const before = tab();
            sync(on);
            expect(tab()).toBe(before);
            sync(makeSdkSession("s1"));
            expect(tab()?.notifications).toBeUndefined();
        }
    });
});
