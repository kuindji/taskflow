import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    type AgentAvailability,
    type Project,
    type Task,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { NewTaskSheet } from "../components/NewTaskSheet";
import { NewSessionSheet } from "../components/NewSessionSheet";
import { HomeScreen } from "./HomeScreen";
import { WorkspaceScreen } from "./WorkspaceScreen";
import { useMobileStore } from "../store/mobile-store";
import { fetchAgentModels } from "../lib/agent-options";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    useMobileStore.getState().reset();
});

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A backend that starts the session but loses the first reply, then (like the real backend)
 * answers a retry carrying the same launchId with the session it already created.
 */
function lostReplyBackend(sessionId: string) {
    const launches = new Map<string, string>();
    let created = 0;
    return {
        get created() {
            return created;
        },
        handle(payload: unknown): Promise<unknown> {
            const launchId = (payload as { launchId?: unknown }).launchId;
            if (typeof launchId !== "string") throw new Error("Expected a launchId");
            const existing = launches.get(launchId);
            if (existing) return Promise.resolve({ sessionId: existing, mode: "sdk" });
            created += 1;
            launches.set(launchId, `${sessionId}-${created}`);
            return Promise.reject(new Error("WebSocket closed"));
        },
    };
}

class FakeTransport implements SdkTransport {
    readonly sent: Array<{ type: string; payload: unknown }> = [];
    private readonly eventHandlers = new Set<(event: WsEvent) => void>();
    private readonly reconnectHandlers = new Set<() => void>();
    handler: (type: string, payload: unknown) => Promise<unknown>;

    constructor(handler: (type: string, payload: unknown) => Promise<unknown>) {
        this.handler = handler;
    }

    sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
        this.sent.push({ type, payload });
        return this.handler(type, payload) as Promise<TRes>;
    }

    subscribeEvents(handler: (event: WsEvent) => void): () => void {
        this.eventHandlers.add(handler);
        return () => this.eventHandlers.delete(handler);
    }

    onReconnect(handler: () => void): () => void {
        this.reconnectHandlers.add(handler);
        return () => this.reconnectHandlers.delete(handler);
    }

    emitEvent(event: WsEvent): void {
        for (const handler of this.eventHandlers) {
            handler(event);
        }
    }

    emitReconnect(): void {
        for (const handler of this.reconnectHandlers) {
            handler();
        }
    }
}

const project: Project = {
    id: "proj-1",
    name: "Taskflow",
    path: "/repo/taskflow",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-13T00:00:00.000Z",
};

const agents: AgentAvailability[] = [
    { type: "claude", available: true, path: "/usr/local/bin/claude", version: "2.1.345" },
    { type: "codex", available: true, path: "/usr/local/bin/codex", version: "0.177.1" },
];

function makeTask(overrides: Partial<Task> = {}): Task {
    return {
        id: "task-1",
        projectId: "proj-1",
        title: "Implement feature",
        description: "Build mobile flow",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions: [],
        attributes: [],
        createdAt: "2026-12-13T00:00:00.000Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        ...overrides,
    };
}

describe("NewTaskSheet worktree-safe auto-start", () => {
    test("disabled worktree (enabled: false, path: null) launches SESSION_CREATE immediately without waiting or sending initCommand", async () => {
        const opened: Array<{ taskId: string; sessionId?: string }> = [];
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_CREATE) {
                return makeTask({
                    worktree: { enabled: false, path: null, branch: null, pr: null },
                });
            }
            if (type === MSG.SESSION_CREATE) {
                return { sessionId: "sess-1", mode: "sdk" };
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <NewTaskSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    projects={[project]}
                    agents={agents}
                    settings={null}
                    onTaskOpened={(taskId, sessionId) => opened.push({ taskId, sessionId })}
                />,
            );
        });

        // Uncheck worktree toggle
        const worktreeCheckbox = container.querySelector<HTMLInputElement>(
            'input[aria-label="Create isolated git worktree"]',
        );
        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!worktreeCheckbox || !textarea || !submitBtn) {
            throw new Error("Expected NewTaskSheet form controls");
        }

        act(() => {
            worktreeCheckbox.click();
            setTextareaValue(textarea, "Quick main checkout task");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        const taskCreateCall = transport.sent.find((c) => c.type === MSG.TASK_CREATE);
        if (!taskCreateCall) throw new Error("Expected TASK_CREATE request");
        expect(taskCreateCall.payload).not.toHaveProperty("initCommand");
        expect((taskCreateCall.payload as { worktree: boolean }).worktree).toBe(false);

        const sessionCreateCall = transport.sent.find((c) => c.type === MSG.SESSION_CREATE);
        if (!sessionCreateCall) throw new Error("Expected SESSION_CREATE");
        const { launchId, ...sessionCreatePayload } = sessionCreateCall.payload as {
            launchId?: unknown;
        };
        expect(typeof launchId).toBe("string");
        expect(sessionCreatePayload).toEqual({ taskId: "task-1", type: "claude", mode: "sdk" });
        expect(opened).toEqual([{ taskId: "task-1", sessionId: "sess-1" }]);
    });

    test("delayed worktree init defers SESSION_CREATE until TASK_UPDATED sets worktree.path", async () => {
        const opened: Array<{ taskId: string; sessionId?: string }> = [];
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_CREATE) {
                return makeTask({
                    worktree: { enabled: true, path: null, branch: null, pr: null },
                });
            }
            if (type === MSG.SESSION_CREATE) {
                return { sessionId: "sess-wt", mode: "sdk" };
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <NewTaskSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    projects={[project]}
                    agents={agents}
                    settings={null}
                    onTaskOpened={(taskId, sessionId) => opened.push({ taskId, sessionId })}
                />,
            );
        });

        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!textarea || !submitBtn) throw new Error("Expected form controls");

        act(() => {
            setTextareaValue(textarea, "Worktree task");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        // Must NOT launch session yet while worktree.path is null
        expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(0);
        expect(container.querySelector('[data-testid="worktree-waiting-banner"]')).not.toBeNull();

        // Now TASK_UPDATED delivers ready worktree.path
        await act(async () => {
            transport.emitEvent({
                type: MSG.TASK_UPDATED,
                payload: makeTask({
                    worktree: {
                        enabled: true,
                        path: "/repo/taskflow/.worktrees/wt-1",
                        branch: "task/wt-1",
                        pr: null,
                    },
                }),
            });
            await flush();
        });

        const sessionCreates = transport.sent.filter((c) => c.type === MSG.SESSION_CREATE);
        expect(sessionCreates).toHaveLength(1);
        const { launchId, ...sessionCreatePayload } = sessionCreates[0].payload as {
            launchId?: unknown;
        };
        expect(typeof launchId).toBe("string");
        expect(sessionCreatePayload).toEqual({ taskId: "task-1", type: "claude", mode: "sdk" });
        expect(opened).toEqual([{ taskId: "task-1", sessionId: "sess-wt" }]);
    });

    test.each([
        ["nonzero init exit", "Init command exited with code 1"],
        ["init timeout", "Init command timed out after 5 minutes"],
        ["worktree creation failure", "git worktree add failed: branch already exists"],
    ])(
        "aborts auto-start on %s and requires explicit TASK_DISABLE_FAILED_WORKTREE + explicit user tap before launching",
        async (_label, setupError) => {
            const opened: Array<{ taskId: string; sessionId?: string }> = [];
            const transport = new FakeTransport(async (type) => {
                if (type === MSG.TASK_CREATE) {
                    return makeTask({
                        worktree: { enabled: true, path: null, branch: null, pr: null },
                    });
                }
                if (type === MSG.TASK_DISABLE_FAILED_WORKTREE) {
                    return makeTask({
                        worktree: { enabled: false, path: null, branch: null, pr: null },
                    });
                }
                if (type === MSG.SESSION_CREATE) {
                    return { sessionId: "sess-main", mode: "sdk" };
                }
                return {};
            });

            const container = document.createElement("div");
            document.body.appendChild(container);
            const root = createRoot(container);
            cleanups.push(() => act(() => root.unmount()));

            act(() => {
                root.render(
                    <NewTaskSheet
                        open
                        onClose={() => {}}
                        transport={transport}
                        projects={[project]}
                        agents={agents}
                        settings={null}
                        onTaskOpened={(taskId, sessionId) => opened.push({ taskId, sessionId })}
                    />,
                );
            });

            const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
            const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
            if (!textarea || !submitBtn) throw new Error("Expected form controls");

            act(() => {
                setTextareaValue(textarea, "Task whose worktree fails");
            });
            await act(async () => {
                submitBtn.click();
                await flush();
            });

            await act(async () => {
                transport.emitEvent({
                    type: MSG.TASK_UPDATED,
                    payload: makeTask({
                        worktree: {
                            enabled: true,
                            path: null,
                            branch: null,
                            pr: null,
                            setupError,
                        },
                    }),
                });
                await flush();
            });

            // Auto-start MUST be aborted — zero SESSION_CREATE calls
            expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(0);
            const failedBanner = container.querySelector(
                '[data-testid="new-task-worktree-failed"]',
            );
            expect(failedBanner?.textContent).toContain(setupError);

            // Step 1: explicit "Use Main Checkout" calls TASK_DISABLE_FAILED_WORKTREE, still no auto-launch
            const useMainBtn = [...container.querySelectorAll("button")].find((b) =>
                b.textContent?.includes("Use Main Checkout"),
            );
            if (!useMainBtn) throw new Error("Expected Use Main Checkout button");

            await act(async () => {
                useMainBtn.click();
                await flush();
            });

            expect(
                transport.sent.filter((c) => c.type === MSG.TASK_DISABLE_FAILED_WORKTREE),
            ).toEqual([{ type: MSG.TASK_DISABLE_FAILED_WORKTREE, payload: { taskId: "task-1" } }]);
            expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(0);

            // Step 2: explicit user tap starts the session in main checkout
            const startBtn = [...container.querySelectorAll("button")].find((b) =>
                b.textContent?.includes("Start Claude in Main Checkout"),
            );
            if (!startBtn) throw new Error("Expected Start Claude in Main Checkout button");

            await act(async () => {
                startBtn.click();
                await flush();
            });

            expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(1);
            expect(opened).toEqual([{ taskId: "task-1", sessionId: "sess-main" }]);
        },
    );
});

describe("WorkspaceScreen failed worktree recovery with archived subtask", () => {
    test("reopening a Disabled root task renders recovery button when an archived subtask remains Failed", async () => {
        const disabledRoot = makeTask({
            id: "root-1",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        const failedArchivedSubtask = makeTask({
            id: "sub-archived-1",
            parentId: "root-1",
            status: "archived",
            archivedAt: "2026-12-13T01:00:00.000Z",
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "Init command exited with code 2",
            },
        });

        useMobileStore.setState({
            projects: [project],
            tasks: [disabledRoot],
            archivedTasks: [],
            agents,
        });

        let cleanedUp = false;
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_LIST_ARCHIVED) {
                return {
                    tasks: cleanedUp
                        ? [
                              {
                                  ...failedArchivedSubtask,
                                  worktree: { enabled: false, path: null, branch: null, pr: null },
                              },
                          ]
                        : [failedArchivedSubtask],
                };
            }
            if (type === MSG.TASK_DISABLE_FAILED_WORKTREE) {
                cleanedUp = true;
                return disabledRoot;
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <WorkspaceScreen
                    transport={transport}
                    target={{ kind: "task", id: "root-1" }}
                    onBack={() => {}}
                />,
            );
            await flush();
        });

        expect(transport.sent.some((c) => c.type === MSG.TASK_LIST_ARCHIVED)).toBe(true);
        const banner = container.querySelector(
            '[data-testid="workspace-worktree-recovery-banner"]',
        );
        if (!banner) throw new Error("Expected recovery banner");
        expect(banner.textContent).toContain("Finish Worktree Cleanup");
        expect(banner.textContent).toContain("Init command exited with code 2");

        const cleanupBtn = banner.querySelector("button");
        if (!cleanupBtn) throw new Error("Expected cleanup button");
        await act(async () => {
            cleanupBtn.click();
            await flush();
        });

        expect(transport.sent.filter((c) => c.type === MSG.TASK_DISABLE_FAILED_WORKTREE)).toEqual([
            { type: MSG.TASK_DISABLE_FAILED_WORKTREE, payload: { taskId: "root-1" } },
        ]);
        expect(
            container.querySelector('[data-testid="workspace-worktree-recovery-banner"]'),
        ).toBeNull();
    });

    test("blocks Git Changes button while task worktree is pending or failed", async () => {
        for (const worktree of [
            { enabled: true, path: null, branch: null, pr: null },
            {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "git worktree add failed",
            },
        ]) {
            const pendingOrFailedTask = makeTask({ id: "wt-task", worktree });
            useMobileStore.setState({
                projects: [project],
                tasks: [pendingOrFailedTask],
                archivedTasks: [],
                agents,
            });
            const transport = new FakeTransport(async (type) => {
                if (type === MSG.TASK_LIST_ARCHIVED) return { tasks: [] };
                return {};
            });

            const container = document.createElement("div");
            document.body.appendChild(container);
            const root = createRoot(container);
            cleanups.push(() => act(() => root.unmount()));

            await act(async () => {
                root.render(
                    <WorkspaceScreen
                        transport={transport}
                        connectionStatus="connected"
                        target={{ kind: "task", id: "wt-task" }}
                        onBack={() => {}}
                    />,
                );
                await flush();
            });

            const changesBtn = [...container.querySelectorAll("button")].find(
                (b) => b.textContent?.trim() === "Changes",
            );
            expect(changesBtn).toBeUndefined();
            expect(transport.sent.filter((c) => c.type.startsWith("git:"))).toHaveLength(0);
        }
    });

    test("retries TASK_LIST_ARCHIVED once connectionStatus transitions from connecting to connected", async () => {
        const disabledRoot = makeTask({
            id: "root-refresh",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        const failedArchivedSubtask = makeTask({
            id: "sub-archived-2",
            parentId: "root-refresh",
            status: "archived",
            archivedAt: "2026-12-13T01:00:00.000Z",
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "Subtask init timed out",
            },
        });
        useMobileStore.setState({
            projects: [project],
            tasks: [disabledRoot],
            archivedTasks: [],
            agents,
        });

        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_LIST_ARCHIVED) {
                return { tasks: [failedArchivedSubtask] };
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        // Mount while still connecting -> does not issue TASK_LIST_ARCHIVED yet
        await act(async () => {
            root.render(
                <WorkspaceScreen
                    transport={transport}
                    connectionStatus="connecting"
                    target={{ kind: "task", id: "root-refresh" }}
                    onBack={() => {}}
                />,
            );
            await flush();
        });
        expect(transport.sent.filter((c) => c.type === MSG.TASK_LIST_ARCHIVED)).toHaveLength(0);

        // Transition to connected -> fetches archived tasks and renders recovery banner
        await act(async () => {
            root.render(
                <WorkspaceScreen
                    transport={transport}
                    connectionStatus="connected"
                    target={{ kind: "task", id: "root-refresh" }}
                    onBack={() => {}}
                />,
            );
            await flush();
        });

        expect(transport.sent.filter((c) => c.type === MSG.TASK_LIST_ARCHIVED)).toHaveLength(1);
        expect(
            container.querySelector('[data-testid="workspace-worktree-recovery-banner"]')
                ?.textContent,
        ).toContain("Finish Worktree Cleanup");
    });

    test("starts at most one SDK session when TASK_UPDATED races with an in-flight reconnect TASK_LIST", async () => {
        const pendingTaskList: { resolve?: (value: unknown) => void } = {};
        const readyTask = makeTask({
            worktree: {
                enabled: true,
                path: "/repo/taskflow/.worktrees/wt-race",
                branch: "task/wt-race",
                pr: null,
            },
        });

        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_CREATE) {
                return makeTask({
                    worktree: { enabled: true, path: null, branch: null, pr: null },
                });
            }
            if (type === MSG.TASK_LIST) {
                return new Promise((resolve) => {
                    pendingTaskList.resolve = resolve;
                });
            }
            if (type === MSG.SESSION_CREATE) {
                return { sessionId: "sess-once", mode: "sdk" };
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <NewTaskSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    projects={[project]}
                    agents={agents}
                    settings={null}
                    onTaskOpened={() => {}}
                />,
            );
        });

        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!textarea || !submitBtn) throw new Error("Expected form controls");

        act(() => {
            setTextareaValue(textarea, "Race test task");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        // Trigger reconnect refetch so TASK_LIST is in flight
        act(() => {
            transport.emitReconnect();
        });

        // TASK_UPDATED arrives first, then the in-flight TASK_LIST resolves with the same ready task
        await act(async () => {
            transport.emitEvent({ type: MSG.TASK_UPDATED, payload: readyTask });
            pendingTaskList.resolve?.({ tasks: [readyTask] });
            await flush();
        });

        expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(1);
    });

    test("loadInitialData preserves live TASK_UPDATED events arriving after TASK_LIST while other requests finish", async () => {
        const pendingSettings: { resolve?: (value: unknown) => void } = {};
        const pendingTask = makeTask({
            id: "task-refresh",
            worktree: { enabled: true, path: null, branch: null, pr: null },
        });
        const readyTask = makeTask({
            id: "task-refresh",
            worktree: {
                enabled: true,
                path: "/repo/taskflow/.worktrees/ready",
                branch: "task/ready",
                pr: null,
            },
        });

        const transport = new FakeTransport(async (type) => {
            if (type === MSG.PROJECT_LIST) return { projects: [project] };
            if (type === MSG.TASK_LIST) return { tasks: [pendingTask] };
            if (type === MSG.AGENTS_LIST) return { agents };
            if (type === MSG.SDK_PENDING_REQUESTS_LIST) return { counts: {}, statuses: {} };
            if (type === MSG.SETTINGS_GET) {
                return new Promise((resolve) => {
                    pendingSettings.resolve = resolve;
                });
            }
            return {};
        });

        const loadPromise = useMobileStore.getState().loadInitialData(transport);
        await flush();

        // Live TASK_UPDATED arrives after TASK_LIST resolved, before SETTINGS_GET finishes
        useMobileStore.getState().applyEvent({ type: MSG.TASK_UPDATED, payload: readyTask });
        pendingSettings.resolve?.(null);
        await loadPromise;

        const stored = useMobileStore.getState().tasks.find((t) => t.id === "task-refresh");
        expect(stored?.worktree.path).toBe("/repo/taskflow/.worktrees/ready");
    });

    test("fetchAgentModels keeps backend-prefixed OpenCode model IDs intact", async () => {
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.OPENCODE_MODELS) {
                return {
                    models: [
                        { id: "anthropic/claude-sonnet-4", provider: "anthropic" },
                        { id: "gpt-5", provider: "openai" },
                    ],
                };
            }
            return {};
        });

        const result = await fetchAgentModels(transport, "opencode");
        expect(result).toEqual({
            ok: true,
            models: [
                { value: "anthropic/claude-sonnet-4", label: "anthropic/claude-sonnet-4" },
                { value: "openai/gpt-5", label: "openai/gpt-5" },
            ],
        });
    });

    test("keeps created task on SESSION_CREATE failure so retry launches session without creating a duplicate task", async () => {
        let sessionAttempts = 0;
        const opened: Array<{ taskId: string; sessionId?: string }> = [];
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_CREATE) {
                return makeTask({
                    id: "task-once",
                    worktree: { enabled: false, path: null, branch: null, pr: null },
                });
            }
            if (type === MSG.SESSION_CREATE) {
                sessionAttempts += 1;
                if (sessionAttempts === 1) {
                    throw new Error("Driver busy");
                }
                return { sessionId: "sess-retry", mode: "sdk" };
            }
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <NewTaskSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    projects={[project]}
                    agents={agents}
                    settings={null}
                    onTaskOpened={(taskId, sessionId) => opened.push({ taskId, sessionId })}
                />,
            );
        });

        const worktreeCheckbox = container.querySelector<HTMLInputElement>(
            'input[aria-label="Create isolated git worktree"]',
        );
        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!worktreeCheckbox || !textarea || !submitBtn) {
            throw new Error("Expected form controls");
        }

        act(() => {
            worktreeCheckbox.click();
            setTextareaValue(textarea, "No duplicate task");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        expect(
            container.querySelector('[data-testid="new-task-session-failed"]')?.textContent,
        ).toContain("Driver busy");

        const retryBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Retry Claude Session"),
        );
        if (!retryBtn) throw new Error("Expected Retry Claude Session button");
        await act(async () => {
            retryBtn.click();
            await flush();
        });

        expect(transport.sent.filter((c) => c.type === MSG.TASK_CREATE)).toHaveLength(1);
        expect(transport.sent.filter((c) => c.type === MSG.SESSION_CREATE)).toHaveLength(2);
        expect(opened).toEqual([{ taskId: "task-once", sessionId: "sess-retry" }]);
    });

    test("replays live TASK_UPDATED received while TASK_LIST is still in flight and reconciles parent archive/delete cascades", async () => {
        const pendingTaskList: { resolve?: (value: unknown) => void } = {};
        const staleTask = makeTask({ id: "t-live", title: "Old title" });
        const freshTask = makeTask({ id: "t-live", title: "New title" });
        const childTask = makeTask({ id: "t-child", parentId: "t-live", title: "Subtask" });

        const transport = new FakeTransport(async (type) => {
            if (type === MSG.PROJECT_LIST) return { projects: [project] };
            if (type === MSG.TASK_LIST) {
                return new Promise((resolve) => {
                    pendingTaskList.resolve = resolve;
                });
            }
            if (type === MSG.AGENTS_LIST) return { agents };
            if (type === MSG.SETTINGS_GET) return null;
            if (type === MSG.SDK_PENDING_REQUESTS_LIST) return { counts: {}, statuses: {} };
            return {};
        });

        const loadPromise = useMobileStore.getState().loadInitialData(transport);
        await flush();

        // TASK_UPDATED arrives BEFORE TASK_LIST resolves
        useMobileStore.getState().applyEvent({ type: MSG.TASK_UPDATED, payload: freshTask });
        pendingTaskList.resolve?.({ tasks: [staleTask, childTask] });
        await loadPromise;

        expect(useMobileStore.getState().tasks.find((t) => t.id === "t-live")?.title).toBe(
            "New title",
        );

        // Parent archive cascades to subtask in store
        useMobileStore.getState().applyEvent({
            type: MSG.TASK_UPDATED,
            payload: { ...freshTask, status: "archived", archivedAt: "2026-12-13T02:00:00.000Z" },
        });
        expect(useMobileStore.getState().tasks.find((t) => t.id === "t-child")).toBeUndefined();
        expect(
            useMobileStore.getState().archivedTasks.find((t) => t.id === "t-child"),
        ).toBeDefined();

        // Parent delete cascades to subtask
        useMobileStore.getState().applyEvent({
            type: MSG.TASK_DELETED,
            payload: { id: "t-live" },
        });
        expect(
            useMobileStore.getState().archivedTasks.find((t) => t.id === "t-child"),
        ).toBeUndefined();
    });

    test("ordinary active parent update does not restore an independently archived subtask, and retry reuses the launchId of a lost SESSION_CREATE reply", async () => {
        const parentTask = makeTask({ id: "p-1", title: "Parent" });
        const archivedChild = makeTask({
            id: "c-arch",
            parentId: "p-1",
            status: "archived",
            archivedAt: "2026-12-13T01:00:00.000Z",
        });
        useMobileStore.setState({
            projects: [project],
            tasks: [parentTask],
            archivedTasks: [archivedChild],
        });

        // Renaming active parent MUST keep archivedChild archived
        useMobileStore.getState().applyEvent({
            type: MSG.TASK_UPDATED,
            payload: { ...parentTask, title: "Parent Renamed" },
        });
        expect(useMobileStore.getState().tasks.find((t) => t.id === "c-arch")).toBeUndefined();
        expect(
            useMobileStore.getState().archivedTasks.find((t) => t.id === "c-arch"),
        ).toBeDefined();

        // Retry after a dropped reply resends the same launchId, so the backend returns the
        // session it already started instead of starting a second one.
        const opened: Array<{ taskId: string; sessionId?: string }> = [];
        const createdTask = makeTask({
            id: "task-lost-reply",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        const backend = lostReplyBackend("sess-already-created");
        const transport = new FakeTransport(async (type, payload) => {
            if (type === MSG.TASK_CREATE) return createdTask;
            if (type === MSG.SESSION_CREATE) return backend.handle(payload);
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <NewTaskSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    projects={[project]}
                    agents={agents}
                    settings={null}
                    onTaskOpened={(taskId, sessionId) => opened.push({ taskId, sessionId })}
                />,
            );
        });

        const worktreeCheckbox = container.querySelector<HTMLInputElement>(
            'input[aria-label="Create isolated git worktree"]',
        );
        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!worktreeCheckbox || !textarea || !submitBtn) {
            throw new Error("Expected form controls");
        }

        act(() => {
            worktreeCheckbox.click();
            setTextareaValue(textarea, "Lost reply task");
        });
        await act(async () => {
            submitBtn.click();
            await flush();
        });

        const retryBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Retry Claude Session"),
        );
        if (!retryBtn) throw new Error("Expected Retry button");
        await act(async () => {
            retryBtn.click();
            await flush();
        });

        expect(backend.created).toBe(1);
        expect(opened).toEqual([
            { taskId: "task-lost-reply", sessionId: "sess-already-created-1" },
        ]);
    });

    test("HomeScreen with visible projects mounts closed NewTaskSheet with zero render loop, NewSessionSheet retries reuse the launchId, and loadArchivedTasks replays live updates", async () => {
        // 1. HomeScreen with visible project must NOT loop when NewTaskSheet is closed
        useMobileStore.setState({
            projects: [project],
            tasks: [makeTask({ id: "home-t1" })],
            agents,
            initialLoaded: true,
            loading: false,
        });
        const homeTransport = new FakeTransport(async () => ({}));
        const homeContainer = document.createElement("div");
        document.body.appendChild(homeContainer);
        const homeRoot = createRoot(homeContainer);
        cleanups.push(() => act(() => homeRoot.unmount()));

        const errorSpyCalls: string[] = [];
        const origConsoleError = console.error;
        console.error = (...args: unknown[]) => {
            errorSpyCalls.push(args.map((a) => String(a)).join(" "));
        };
        try {
            await act(async () => {
                homeRoot.render(
                    <HomeScreen
                        transport={homeTransport}
                        connectionStatus="connected"
                        onOpenTask={() => {}}
                        onOpenProject={() => {}}
                        onSignOut={() => {}}
                    />,
                );
                await flush();
            });
        } finally {
            console.error = origConsoleError;
        }
        expect(errorSpyCalls.some((msg) => msg.includes("Maximum update depth"))).toBe(false);

        // 2. loadArchivedTasks replays intervening TASK_UPDATED over stale archived response
        const pendingArchived: { resolve?: (v: unknown) => void } = {};
        const staleChild = makeTask({
            id: "arch-child",
            parentId: "root-1",
            status: "archived",
            archivedAt: "2026-12-13T01:00:00.000Z",
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "Failed init",
            },
        });
        const cleanedChild = {
            ...staleChild,
            worktree: { enabled: false, path: null, branch: null, pr: null },
        };
        const archTransport = new FakeTransport(async (type) => {
            if (type === MSG.TASK_LIST_ARCHIVED) {
                return new Promise((resolve) => {
                    pendingArchived.resolve = resolve;
                });
            }
            return {};
        });
        const archPromise = useMobileStore.getState().loadArchivedTasks(archTransport);
        await flush();
        useMobileStore.getState().applyEvent({ type: MSG.TASK_UPDATED, payload: cleanedChild });
        pendingArchived.resolve?.({ tasks: [staleChild] });
        await archPromise;
        expect(
            useMobileStore.getState().archivedTasks.find((t) => t.id === "arch-child")?.worktree
                .enabled,
        ).toBe(false);

        // 3. NewSessionSheet resubmit after a lost SESSION_CREATE reply reuses the launchId
        const taskForNewSession = makeTask({ id: "t-ns" });
        const createdSessions: string[] = [];
        const nsBackend = lostReplyBackend("sess-ns");
        const nsTransport = new FakeTransport(async (type, payload) => {
            if (type === MSG.SESSION_CREATE) return nsBackend.handle(payload);
            return {};
        });
        const nsContainer = document.createElement("div");
        document.body.appendChild(nsContainer);
        const nsRoot = createRoot(nsContainer);
        cleanups.push(() => act(() => nsRoot.unmount()));

        await act(async () => {
            nsRoot.render(
                <NewSessionSheet
                    open
                    onClose={() => {}}
                    transport={nsTransport}
                    connectionStatus="connected"
                    task={taskForNewSession}
                    agents={agents}
                    settings={null}
                    onSessionCreated={(id) => createdSessions.push(id)}
                />,
            );
            await flush();
        });

        const startBtn = nsContainer.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!startBtn) throw new Error("Expected NewSessionSheet submit button");
        await act(async () => {
            startBtn.click();
            await flush();
        });
        // Resubmit with the same choices -> same launchId -> the session that already started
        await act(async () => {
            startBtn.click();
            await flush();
        });
        expect(nsBackend.created).toBe(1);
        expect(createdSessions).toEqual(["sess-ns-1"]);
    });
});

describe("NewSessionSheet retry after reconnect", () => {
    test("keeps the chosen model across a reconnect so the retry reuses the launchId", async () => {
        const task = makeTask({ id: "t-model" });
        const created: string[] = [];
        const backend = lostReplyBackend("sess-model");
        const transport = new FakeTransport(async (type, payload) => {
            if (type === MSG.SESSION_CREATE) return backend.handle(payload);
            return {};
        });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));
        const render = (connectionStatus: "connected" | "reconnecting") =>
            root.render(
                <NewSessionSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    connectionStatus={connectionStatus}
                    task={task}
                    agents={agents}
                    settings={null}
                    onSessionCreated={(id) => created.push(id)}
                />,
            );

        await act(async () => {
            render("connected");
            await flush();
        });
        const modelSelect = container.querySelector<HTMLSelectElement>(
            'select[aria-label="Model"]',
        );
        const startBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!modelSelect || !startBtn) throw new Error("Expected model select and submit button");
        const chosen = modelSelect.options[1]?.value;
        if (!chosen) throw new Error("Expected a model option");
        await act(async () => {
            modelSelect.value = chosen;
            modelSelect.dispatchEvent(new Event("change", { bubbles: true }));
            await flush();
        });

        await act(async () => {
            startBtn.click();
            await flush();
        });
        // The reply was lost; the phone reconnects and reloads the model list.
        await act(async () => {
            render("reconnecting");
            await flush();
        });
        await act(async () => {
            render("connected");
            await flush();
        });
        expect(modelSelect.value).toBe(chosen);

        await act(async () => {
            startBtn.click();
            await flush();
        });
        expect(backend.created).toBe(1);
        expect(created).toEqual(["sess-model-1"]);
    });
});

describe("WorkspaceScreen interrupted SDK session", () => {
    test("shows Resume and Close above the read-only transcript", async () => {
        const task = makeTask({
            sessions: [
                {
                    id: "sdk-int-1",
                    type: "claude",
                    mode: "sdk",
                    label: "Claude",
                    createdAt: "2026-12-13T00:00:00.000Z",
                    state: "interrupted",
                },
            ],
        });
        useMobileStore.setState({ projects: [project], tasks: [task], archivedTasks: [], agents });
        const transport = new FakeTransport(async (type) => {
            if (type === MSG.SDK_SESSION_TRANSCRIPT) {
                return {
                    snapshot: {
                        sessionId: "sdk-int-1",
                        generation: SDK_TRANSCRIPT_GENERATION,
                        lastSequence: 0,
                        status: "idle",
                        activeTurnId: null,
                        turns: [],
                        items: [
                            {
                                id: "u-1",
                                turnId: "t-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "user_message",
                                text: "Earlier question from the phone",
                            },
                        ],
                        pendingRequests: [],
                        hasMoreHistory: false,
                    },
                };
            }
            if (type === MSG.TASK_LIST_ARCHIVED) return { tasks: [] };
            return {};
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));
        await act(async () => {
            root.render(
                <WorkspaceScreen
                    transport={transport}
                    target={{ kind: "task", id: "task-1" }}
                    initialSessionId="sdk-int-1"
                    onBack={() => {}}
                />,
            );
            await flush();
            await flush();
        });

        const banner = container.querySelector('[data-testid="interrupted-session-banner"]');
        expect(banner?.textContent).toContain("Resume Session");
        expect(container.textContent).toContain("Earlier question from the phone");
        expect(container.querySelector("textarea")).toBeNull();
        expect(transport.sent.some((c) => c.type === MSG.SDK_SESSION_SUBSCRIBE)).toBe(false);
    });
});
