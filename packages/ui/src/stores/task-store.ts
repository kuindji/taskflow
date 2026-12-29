import { create } from "zustand";
import type {
    GitBranchesPayload,
    Task,
    TaskLogEntry,
    TaskLogAddedEvent,
    TaskListResponse,
    TaskCreatePayload,
    TaskDeletePayload,
    TaskDeleteResponse,
    TaskLogListResponse,
} from "@taskflow/shared";
import {
    isUnsupportedRequest,
    MSG,
    sortTasksByCreatedAtDesc,
    TASK_DELETE_TIMEOUT_MS,
} from "@taskflow/shared";
import { createSlices, type Scoped } from "@/lib/backend-scope";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { registerBackendReset } from "./store-reset";
import { useUIStore } from "./ui-store";
import { alert } from "./dialog-store";

/**
 * Mutations take the whole record rather than its id: the record's own
 * `backendId` is the only target a mutation may go to.
 */
interface TaskStore {
    tasks: Scoped<Task>[];
    archivedTasks: Scoped<Task>[];
    showArchive: boolean;
    activeTaskId: string | null;
    loading: boolean;
    taskLogs: Record<string, TaskLogEntry[]>;
    /** Rejects when the request fails, so a bootstrap can tell the machine is unusable. */
    fetchTasks(backendId: string): Promise<void>;
    fetchArchivedTasks(backendId: string): Promise<void>;
    setShowArchive(show: boolean): void;
    /** A task's machine is its project's, so the caller passes the project's `backendId`. */
    createTask(backendId: string, payload: TaskCreatePayload): Promise<Scoped<Task>>;
    updateTask(task: Scoped<Task>, updates: Partial<Task>): Promise<void>;
    archiveTask(task: Scoped<Task>): Promise<void>;
    unarchiveTask(task: Scoped<Task>): Promise<void>;
    /** Without `worktree`, the task's worktree and branch stay. */
    deleteTask(
        task: Scoped<Task>,
        options?: { worktree?: "worktree" | "worktree-and-branch" },
    ): Promise<void>;
    setActiveTask(id: string | null): void;
    fetchTaskLog(task: Scoped<Task>): Promise<void>;
    appendLogEntry(taskId: string, entry: TaskLogEntry): void;
}

/**
 * The selected task when only the archive holds it. It is shown read-only and
 * is never a workspace: nothing may run in it or act on it.
 */
export function selectedArchivedTask(
    state: Pick<TaskStore, "activeTaskId" | "tasks" | "archivedTasks">,
): Scoped<Task> | null {
    const { activeTaskId, tasks, archivedTasks } = state;
    if (!activeTaskId || tasks.some((t) => t.id === activeTaskId)) return null;
    return archivedTasks.find((t) => t.id === activeTaskId) ?? null;
}

const live = createSlices<Task>();
const archived = createSlices<Task>();

function publish(): void {
    useTaskStore.setState({ tasks: live.read(), archivedTasks: archived.read() });
}

async function requestTasks(backendId: string, type: string): Promise<Task[]> {
    const { tasks } = await sendRequest<TaskListResponse>(backendId, type);
    return sortTasksByCreatedAtDesc(tasks);
}

/**
 * An older machine would ignore the branch of a create request and make a new one. It doesn't
 * know the list of branches either, so asking for that tells.
 */
async function requireExistingBranches(backendId: string, projectId: string): Promise<void> {
    const payload: GitBranchesPayload = { projectId, fetch: false };
    try {
        await sendRequest(backendId, MSG.GIT_BRANCHES, payload);
    } catch (error) {
        if (!isUnsupportedRequest(error, MSG.GIT_BRANCHES)) throw error;
        throw new Error("Update Taskflow on this machine to use an existing branch.", {
            cause: error,
        });
    }
}

/** A task and its subtasks: archiving or deleting one takes the others with it. */
function withoutTaskFamily(items: Scoped<Task>[], id: string): Scoped<Task>[] {
    return items.filter((t) => t.id !== id && t.parentId !== id);
}

function activeTaskAfterRemoving(id: string): string | null {
    const { activeTaskId, tasks } = useTaskStore.getState();
    const removed =
        activeTaskId === id || tasks.some((t) => t.parentId === id && t.id === activeTaskId);
    return removed ? null : activeTaskId;
}

/** A deleted task leaves both lists, with its subtasks. */
function dropDeletedTask(backendId: string, id: string): void {
    const activeTaskId = activeTaskAfterRemoving(id);
    live.apply(backendId, (items) => withoutTaskFamily(items, id));
    archived.apply(backendId, (items) => withoutTaskFamily(items, id));
    useTaskStore.setState({
        tasks: live.read(),
        archivedTasks: archived.read(),
        activeTaskId,
    });
}

export const useTaskStore = create<TaskStore>((set) => ({
    tasks: [],
    archivedTasks: [],
    showArchive: false,
    activeTaskId: null,
    loading: false,
    taskLogs: {},
    async fetchTasks(backendId) {
        set({ loading: true });
        try {
            const before = live.read().filter((t) => t.backendId === backendId);
            const landed = await live.load(backendId, () => requestTasks(backendId, MSG.TASK_LIST));
            if (!landed) return;
            // Only a task this machine held can have vanished from it; an active
            // task on another machine is not this response's to clear.
            const { activeTaskId } = useTaskStore.getState();
            const vanished =
                before.some((t) => t.id === activeTaskId) &&
                !live.read().some((t) => t.backendId === backendId && t.id === activeTaskId);
            useTaskStore.setState({
                tasks: live.read(),
                activeTaskId: vanished ? null : activeTaskId,
            });
            // The archive view follows every list refresh: a machine attached
            // while it is shown joins it, and a reconnect replaces what the
            // machine archived or restored while this client was away.
            if (useTaskStore.getState().showArchive) {
                useTaskStore
                    .getState()
                    .fetchArchivedTasks(backendId)
                    .catch(() => {});
            }
        } finally {
            set({ loading: false });
        }
    },
    async fetchArchivedTasks(backendId) {
        const landed = await archived.load(backendId, () =>
            requestTasks(backendId, MSG.TASK_LIST_ARCHIVED),
        );
        if (landed) publish();
    },
    setShowArchive(show) {
        set({ showArchive: show });
        if (!show) {
            // An archived task is selected only from the archive view.
            if (selectedArchivedTask(useTaskStore.getState())) set({ activeTaskId: null });
            return;
        }
        // The archive view lists every machine the live list does.
        for (const backendId of live.backends()) {
            useTaskStore
                .getState()
                .fetchArchivedTasks(backendId)
                .catch(() => {});
        }
    },
    async createTask(backendId, payload) {
        if (payload.branch) await requireExistingBranches(backendId, payload.projectId);
        const task = await sendRequest<Task>(backendId, MSG.TASK_CREATE, payload);
        // TASK_CREATE does not broadcast to its sender, so this response is the
        // only write. Going through `apply` is what makes a TASK_LIST already
        // in flight land with it replayed rather than erase it.
        return insertTask(backendId, task);
    },
    async updateTask(task, updates) {
        const updated = await sendRequest<Task>(task.backendId, MSG.TASK_UPDATE, {
            id: task.id,
            ...updates,
        });
        applyTaskUpdate(task.backendId, updated);
    },
    async archiveTask(task) {
        await sendRequest(task.backendId, MSG.TASK_ARCHIVE, { id: task.id });
        moveTaskToArchive(task.backendId, task.id);
    },
    async unarchiveTask(task) {
        try {
            await sendRequest(task.backendId, MSG.TASK_UNARCHIVE, { id: task.id });
        } catch (err) {
            // The backend refuses a subtask whose parent is still archived.
            void alert({
                title: "Could not restore task",
                description: err instanceof Error ? err.message : String(err),
            });
            return;
        }
        restoreTaskFromArchive(task.backendId, task.id);
    },
    async deleteTask(task, options) {
        const payload: TaskDeletePayload = { id: task.id };
        if (options?.worktree === "worktree") payload.deleteWorktreeOnly = true;
        if (options?.worktree === "worktree-and-branch") payload.deleteWorktree = true;
        const response = await sendRequest<TaskDeleteResponse>(
            task.backendId,
            MSG.TASK_DELETE,
            payload,
            TASK_DELETE_TIMEOUT_MS,
        );
        dropDeletedTask(task.backendId, task.id);
        if (response.cleanupError) {
            void alert({ title: "Worktree cleanup failed", description: response.cleanupError });
        }
    },
    setActiveTask(id) {
        set({ activeTaskId: id });
    },
    async fetchTaskLog(task) {
        const { entries } = await sendRequest<TaskLogListResponse>(
            task.backendId,
            MSG.TASK_LOG_LIST,
            { taskId: task.id },
        );
        set((s) => ({
            taskLogs: { ...s.taskLogs, [task.id]: entries },
        }));
    },
    appendLogEntry(taskId, entry) {
        set((s) => ({
            taskLogs: {
                ...s.taskLogs,
                [taskId]: [...(s.taskLogs[taskId] ?? []), entry],
            },
        }));
    },
}));

/**
 * Adds a task unless the slice already holds it. The check sits inside the
 * write because a replay over a list response that already lists the task
 * must not add it a second time.
 */
function insertTask(backendId: string, task: Task): Scoped<Task> {
    const scoped = { ...task, backendId };
    live.apply(backendId, (items) =>
        items.some((t) => t.id === task.id) ? items : sortTasksByCreatedAtDesc([...items, scoped]),
    );
    publish();
    return scoped;
}

/** An archived task leaves the live list with its subtasks, whoever archived it. */
function moveTaskToArchive(backendId: string, id: string): void {
    const activeTaskId = activeTaskAfterRemoving(id);
    live.apply(backendId, (items) => withoutTaskFamily(items, id));
    useTaskStore.setState({ tasks: live.read(), activeTaskId });
    if (useTaskStore.getState().showArchive) {
        useTaskStore
            .getState()
            .fetchArchivedTasks(backendId)
            .catch(() => {});
    }
}

/** A restore brings the task's subtasks back too, and only a list fetch returns those. */
function restoreTaskFromArchive(backendId: string, id: string): void {
    archived.apply(backendId, (items) => withoutTaskFamily(items, id));
    publish();
    useTaskStore
        .getState()
        .fetchTasks(backendId)
        .catch(() => {});
}

function applyTaskUpdate(backendId: string, task: Task): void {
    live.apply(backendId, (items) =>
        sortTasksByCreatedAtDesc(items.map((t) => (t.id === task.id ? { ...task, backendId } : t))),
    );
    publish();
}

registerBackendReset("task-store", (backendId) => {
    const dropped = new Set(
        [...live.read(), ...archived.read()]
            .filter((t) => t.backendId === backendId)
            .map((t) => t.id),
    );
    live.drop(backendId);
    archived.drop(backendId);
    // See the project-store reset for why this is not a reset of its own.
    useUIStore.getState().forgetRecords({ projectIds: new Set(), taskIds: dropped });
    useTaskStore.setState((s) => ({
        tasks: live.read(),
        archivedTasks: archived.read(),
        // The same rule as a list response: only this machine's task can vanish.
        activeTaskId: s.activeTaskId && dropped.has(s.activeTaskId) ? null : s.activeTaskId,
        taskLogs: Object.fromEntries(
            Object.entries(s.taskLogs).filter(([taskId]) => !dropped.has(taskId)),
        ),
    }));
});

function isTask(payload: unknown): payload is Task {
    return !!payload && typeof payload === "object" && "id" in payload;
}

// Listen for task updates from the HTTP API (e.g., title generation).
// Module-level listener — singleton store, registered once.
// Archive and restore made elsewhere (`taskflow-cli task archive`) arrive here
// too, so the task's status decides which list it belongs to.
const _unsubTaskUpdated = onEvent(MSG.TASK_UPDATED, (payload, backendId) => {
    if (!isTask(payload)) return;
    const isLive = live.read().some((t) => t.backendId === backendId && t.id === payload.id);
    if (payload.status === "archived") {
        if (isLive) moveTaskToArchive(backendId, payload.id);
    } else if (isLive) {
        applyTaskUpdate(backendId, payload);
    } else {
        restoreTaskFromArchive(backendId, payload.id);
    }
});

const _unsubTaskCreated = onEvent(MSG.TASK_CREATED, (payload, backendId) => {
    if (isTask(payload)) insertTask(backendId, payload);
});

// Deletions made elsewhere, e.g. `taskflow-cli task delete`.
const _unsubTaskDeleted = onEvent(MSG.TASK_DELETED, (payload, backendId) => {
    const id = (payload as Pick<TaskDeletePayload, "id"> | null)?.id;
    if (typeof id === "string") dropDeletedTask(backendId, id);
});

// Task ids are UUIDs, so a log entry cannot land on another machine's task.
const _unsubTaskLogAdded = onEvent(MSG.TASK_LOG_ADDED, (payload) => {
    const event = payload as TaskLogAddedEvent;
    if (event?.taskId && event?.entry) {
        useTaskStore.getState().appendLogEntry(event.taskId, event.entry);
    }
});

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        _unsubTaskUpdated();
        _unsubTaskCreated();
        _unsubTaskDeleted();
        _unsubTaskLogAdded();
    });
}
