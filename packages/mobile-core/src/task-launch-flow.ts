import {
    MSG,
    getWorktreeState,
    requireExistingBranches,
    type GitBranchesPayload,
    type SdkAgentType,
    type Task,
    type TaskCreatePayload,
    type TaskListResponse,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { launchSession, newLaunchId } from "./session-launch";

/** For reading a repository's branches, and for a create that may wait behind a deletion there. */
export const BRANCH_REQUEST_TIMEOUT_MS = 120_000;

export interface TaskLaunchInput {
    projectId: string;
    title: string;
    description: string;
    worktree: boolean;
    /** An existing branch for the worktree; null makes a new one. */
    branch: string | null;
    /** null opens the task without starting a session. */
    agentType: SdkAgentType | null;
}

export type TaskLaunchFlowState =
    | { phase: "idle" }
    | { phase: "creating"; input: TaskLaunchInput; createId: string }
    | { phase: "create-failed"; input: TaskLaunchInput; createId: string; error: string }
    | { phase: "waiting-worktree"; task: Task; agentType: SdkAgentType }
    | { phase: "launching-session"; task: Task; agentType: SdkAgentType }
    | {
          phase: "session-launch-failed";
          task: Task;
          agentType: SdkAgentType;
          /** Reused by retryLaunch so a launch that did start is not started twice. */
          launchId: string;
          error: string;
      }
    | {
          phase: "worktree-failed";
          task: Task;
          agentType: SdkAgentType;
          error: string;
          /** Set when switching to the main checkout failed. */
          actionError?: string;
      }
    | { phase: "disabling-worktree"; task: Task; agentType: SdkAgentType }
    | { phase: "main-checkout-ready"; task: Task; agentType: SdkAgentType }
    | { phase: "task-unavailable"; error: string };

export interface TaskLaunchFlow {
    getState(): TaskLaunchFlowState;
    subscribe(listener: (state: TaskLaunchFlowState) => void): () => void;
    start(input: TaskLaunchInput): Promise<void>;
    /** worktree-failed → disabling-worktree → main-checkout-ready. */
    useMainCheckout(): Promise<void>;
    /** main-checkout-ready only, on an explicit tap. */
    startInMainCheckout(): Promise<void>;
    /** session-launch-failed only: reuses the failed state's launchId. */
    retryLaunch(): Promise<void>;
    /** create-failed only: the same request again, with the same createId. */
    retryCreate(): Promise<void>;
    /** Drops the run: late results are ignored and the state returns to idle. */
    cancel(): void;
}

interface TaskLaunchFlowDeps {
    transport: SdkTransport;
    upsertTask: (task: Task) => void;
    onOpened: (taskId: string, sessionId?: string) => void;
}

function isTaskPayload(value: unknown): value is Task {
    return (
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "string" &&
        "projectId" in value &&
        typeof value.projectId === "string"
    );
}

function errorMessage(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
}

function failedWorktreeError(task: Task): string {
    return task.worktree.setupError ?? "Worktree setup failed.";
}

/**
 * Create a task, wait for its worktree, then launch an SDK session in it. Framework-free: the
 * app renders `getState()` and calls the actions. Every async step checks the run id, so a
 * cancelled or replaced run never changes the state.
 */
export function createTaskLaunchFlow(deps: TaskLaunchFlowDeps): TaskLaunchFlow {
    const { transport } = deps;
    let state: TaskLaunchFlowState = { phase: "idle" };
    let runId = 0;
    let stopWaiting: (() => void) | null = null;
    const listeners = new Set<(state: TaskLaunchFlowState) => void>();

    const setState = (next: TaskLaunchFlowState) => {
        state = next;
        for (const listener of listeners) listener(next);
    };

    const stopRun = () => {
        stopWaiting?.();
        stopWaiting = null;
    };

    const finish = (run: number, taskId: string, sessionId?: string) => {
        if (run !== runId) return;
        stopRun();
        setState({ phase: "idle" });
        deps.onOpened(taskId, sessionId);
    };

    const launch = async (
        run: number,
        task: Task,
        agentType: SdkAgentType,
        launchId = newLaunchId(),
    ): Promise<void> => {
        if (run !== runId) return;
        setState({ phase: "launching-session", task, agentType });
        try {
            const sessionId = await launchSession(transport, {
                owner: { taskId: task.id },
                target: { kind: "chat", agentType },
                launchId,
            });
            finish(run, task.id, sessionId);
        } catch (err) {
            if (run !== runId) return;
            setState({
                phase: "session-launch-failed",
                task,
                agentType,
                launchId,
                error: errorMessage(err, "Failed to start SDK session"),
            });
        }
    };

    const runCreate = async (input: TaskLaunchInput, createId: string): Promise<void> => {
        stopRun();
        const run = ++runId;
        setState({ phase: "creating", input, createId });

        const agentType = input.agentType;
        let targetTaskId: string | null = null;
        let settled = false;
        const buffered: Task[] = [];
        const bufferedDeletedIds = new Set<string>();
        let bufferedProjectRemoved = false;

        const markUnavailable = (message: string) => {
            if (run !== runId || settled) return;
            settled = true;
            stopRun();
            setState({ phase: "task-unavailable", error: message });
        };

        const evaluate = (candidate: Task) => {
            if (run !== runId || settled) return;
            deps.upsertTask(candidate);

            if (candidate.status !== "active") {
                markUnavailable("This task was archived before setup finished.");
                return;
            }
            if (agentType === null) {
                settled = true;
                finish(run, candidate.id);
                return;
            }
            const worktreeState = getWorktreeState(candidate.worktree);
            if (worktreeState === "ready" || (!input.worktree && worktreeState === "disabled")) {
                settled = true;
                stopRun();
                void launch(run, candidate, agentType);
                return;
            }
            if (input.worktree && worktreeState === "disabled") {
                settled = true;
                stopRun();
                setState({ phase: "main-checkout-ready", task: candidate, agentType });
                return;
            }
            if (worktreeState === "failed") {
                settled = true;
                stopRun();
                setState({
                    phase: "worktree-failed",
                    task: candidate,
                    agentType,
                    error: failedWorktreeError(candidate),
                });
                return;
            }
            setState({ phase: "waiting-worktree", task: candidate, agentType });
        };

        // Subscribe before TASK_CREATE so a fast worktree update can't slip past.
        const unsubEvents = transport.subscribeEvents((event: WsEvent) => {
            if (run !== runId) return;
            if (event.type === MSG.TASK_DELETED) {
                const payload = event.payload as { id?: unknown } | null;
                if (!payload || typeof payload.id !== "string") return;
                if (targetTaskId === null) {
                    bufferedDeletedIds.add(payload.id);
                    return;
                }
                if (payload.id === targetTaskId) {
                    markUnavailable("This task was deleted before setup finished.");
                }
                return;
            }
            if (event.type === MSG.PROJECT_REMOVED) {
                const payload = event.payload as { id?: unknown } | null;
                if (!payload || payload.id !== input.projectId) return;
                if (targetTaskId === null) {
                    bufferedProjectRemoved = true;
                    return;
                }
                markUnavailable("This project was removed before setup finished.");
                return;
            }
            if (event.type !== MSG.TASK_UPDATED || !isTaskPayload(event.payload)) return;
            if (targetTaskId === null) {
                buffered.push(event.payload);
                return;
            }
            if (event.payload.id === targetTaskId) evaluate(event.payload);
        });
        const unsubReconnect = transport.onReconnect?.(() => {
            if (run !== runId || targetTaskId === null) return;
            const taskId = targetTaskId;
            transport.sendRequest<TaskListResponse>(MSG.TASK_LIST, {}).then(
                (res) => {
                    if (run !== runId) return;
                    const found = (res.tasks ?? []).find((task) => task.id === taskId);
                    if (found) evaluate(found);
                    else markUnavailable("This task is no longer active.");
                },
                () => {
                    // Wait for the next reconnect or TASK_UPDATED broadcast.
                },
            );
        });
        stopWaiting = () => {
            unsubEvents();
            unsubReconnect?.();
        };

        const title = input.title.trim();
        const description = input.description.trim();
        const { branch, projectId } = input;
        // initCommand is omitted: the backend derives it from the project's default.
        const payload: TaskCreatePayload = {
            projectId,
            ...(title ? { title } : {}),
            description: branch === null ? description || title : description,
            worktree: input.worktree,
            ...(branch === null ? {} : { branch }),
            createId,
        };
        try {
            if (branch !== null) {
                const list: GitBranchesPayload = { projectId, fetch: false };
                await requireExistingBranches(() =>
                    transport.sendRequest(MSG.GIT_BRANCHES, list, BRANCH_REQUEST_TIMEOUT_MS),
                );
                if (run !== runId) return;
            }
            const created = await transport.sendRequest<Task>(
                MSG.TASK_CREATE,
                payload,
                branch === null ? undefined : BRANCH_REQUEST_TIMEOUT_MS,
            );
            if (run !== runId) return;
            targetTaskId = created.id;
            if (bufferedProjectRemoved) {
                markUnavailable("This project was removed before setup finished.");
                return;
            }
            if (bufferedDeletedIds.has(created.id)) {
                markUnavailable("This task was deleted before setup finished.");
                return;
            }
            let latest = created;
            for (const update of buffered) {
                if (update.id === created.id) latest = update;
            }
            buffered.length = 0;
            evaluate(latest);
        } catch (err) {
            if (run !== runId) return;
            stopRun();
            setState({
                phase: "create-failed",
                input,
                createId,
                error: errorMessage(err, "Failed to create task"),
            });
        }
    };

    return {
        getState: () => state,

        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        start(input) {
            if (state.phase !== "idle" && state.phase !== "create-failed") {
                return Promise.resolve();
            }
            return runCreate(input, newLaunchId());
        },

        retryCreate() {
            if (state.phase !== "create-failed") return Promise.resolve();
            return runCreate(state.input, state.createId);
        },

        async useMainCheckout() {
            if (state.phase !== "worktree-failed") return;
            const { task, agentType } = state;
            const run = runId;
            setState({ phase: "disabling-worktree", task, agentType });
            try {
                const updated = await transport.sendRequest<Task>(
                    MSG.TASK_DISABLE_FAILED_WORKTREE,
                    { taskId: task.id },
                );
                if (run !== runId) return;
                deps.upsertTask(updated);
                setState({ phase: "main-checkout-ready", task: updated, agentType });
            } catch (err) {
                if (run !== runId) return;
                // If the backend already disabled the worktree (e.g. a lost reply on an earlier
                // attempt), reconcile via TASK_LIST instead of trapping the user on an error.
                try {
                    const res = await transport.sendRequest<TaskListResponse>(MSG.TASK_LIST, {});
                    if (run !== runId) return;
                    const found = (res.tasks ?? []).find((candidate) => candidate.id === task.id);
                    if (!found || found.status !== "active") {
                        setState({
                            phase: "task-unavailable",
                            error: "This task is no longer active.",
                        });
                        return;
                    }
                    if (getWorktreeState(found.worktree) === "disabled") {
                        deps.upsertTask(found);
                        setState({ phase: "main-checkout-ready", task: found, agentType });
                        return;
                    }
                } catch {
                    if (run !== runId) return;
                }
                setState({
                    phase: "worktree-failed",
                    task,
                    agentType,
                    error: failedWorktreeError(task),
                    actionError: errorMessage(err, "Failed to disable failed worktree"),
                });
            }
        },

        startInMainCheckout() {
            if (state.phase !== "main-checkout-ready") return Promise.resolve();
            return launch(runId, state.task, state.agentType);
        },

        retryLaunch() {
            if (state.phase !== "session-launch-failed") return Promise.resolve();
            return launch(runId, state.task, state.agentType, state.launchId);
        },

        cancel() {
            runId += 1;
            stopRun();
            if (state.phase !== "idle") setState({ phase: "idle" });
        },
    };
}
