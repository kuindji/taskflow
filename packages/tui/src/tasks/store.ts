import { MSG } from "@taskflow/shared";
import type {
    AttrCreatePayload,
    AttrDeletePayload,
    AttrUpdatePayload,
    Task,
    TaskCreatePayload,
    TaskLogAddedEvent,
    TaskLogEntry,
    TaskLogListResponse,
    TaskUpdatePayload,
} from "@taskflow/shared";
import type { NetLike } from "../net/client";

const MAX_RETAINED_LOGS = 500;
const MAX_RETAINED_TASKS = 50;

function compareLogEntries(left: TaskLogEntry, right: TaskLogEntry): number {
    return left.timestamp.localeCompare(right.timestamp) || left.id.localeCompare(right.id);
}

function capLogs(entries: TaskLogEntry[]): TaskLogEntry[] {
    return entries.length > MAX_RETAINED_LOGS ? entries.slice(-MAX_RETAINED_LOGS) : entries;
}

function chronological(entries: readonly TaskLogEntry[]): TaskLogEntry[] {
    return [...entries].sort(compareLogEntries);
}

function upsertLog(entries: readonly TaskLogEntry[], entry: TaskLogEntry): TaskLogEntry[] {
    const existingIndex = entries.findIndex((candidate) => candidate.id === entry.id);
    if (existingIndex === -1) {
        const last = entries[entries.length - 1];
        if (!last || compareLogEntries(last, entry) <= 0) {
            const next = [...entries, entry];
            return next.length > MAX_RETAINED_LOGS ? next.slice(-MAX_RETAINED_LOGS) : next;
        }
    }
    const next =
        existingIndex === -1
            ? [...entries, entry]
            : entries.map((candidate, index) => (index === existingIndex ? entry : candidate));
    return capLogs(chronological(next));
}

function mergeLogs(
    snapshot: readonly TaskLogEntry[],
    liveEntries: readonly TaskLogEntry[],
): TaskLogEntry[] {
    const byId = new Map<string, TaskLogEntry>();
    for (const entry of snapshot) byId.set(entry.id, entry);
    for (const entry of liveEntries) byId.set(entry.id, entry);
    return capLogs(chronological([...byId.values()]));
}

class TaskDetailStore {
    private readonly logSnapshots = new Map<string, TaskLogEntry[]>();
    private readonly listeners = new Set<() => void>();
    private readonly disposers: (() => void)[] = [];
    private loadToken = 0;
    private selectedTaskId: string | null = null;
    private disposed = false;

    constructor(private readonly net: NetLike) {
        this.disposers.push(
            net.on(MSG.TASK_LOG_ADDED, (payload) => {
                const event = payload as Partial<TaskLogAddedEvent>;
                if (!event.taskId || !event.entry) return;
                this.storeLogs(
                    event.taskId,
                    upsertLog(this.logSnapshots.get(event.taskId) ?? [], event.entry),
                );
                if (this.selectedTaskId === event.taskId) {
                    this.notify();
                }
            }),
        );
    }

    private storeLogs(taskId: string, entries: TaskLogEntry[]): void {
        if (this.logSnapshots.has(taskId)) this.logSnapshots.delete(taskId);
        this.logSnapshots.set(taskId, entries);
        if (this.logSnapshots.size > MAX_RETAINED_TASKS) {
            for (const key of this.logSnapshots.keys()) {
                if (key !== this.selectedTaskId) {
                    this.logSnapshots.delete(key);
                    break;
                }
            }
        }
    }

    logsFor(taskId: string): readonly TaskLogEntry[] {
        return this.logSnapshots.get(taskId) ?? [];
    }

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notify(): void {
        if (this.disposed) return;
        for (const listener of [...this.listeners]) listener();
    }

    async loadLogs(taskId: string): Promise<void> {
        const token = ++this.loadToken;
        this.selectedTaskId = taskId;
        const response = await this.net.request<TaskLogListResponse>(MSG.TASK_LOG_LIST, { taskId });
        if (this.disposed || token !== this.loadToken || this.selectedTaskId !== taskId) {
            return;
        }
        this.storeLogs(taskId, mergeLogs(response.entries, this.logSnapshots.get(taskId) ?? []));
        this.notify();
    }

    selectTask(taskId: string | null): void {
        if (this.selectedTaskId === taskId) return;
        this.selectedTaskId = taskId;
        this.loadToken++;
    }

    create(payload: TaskCreatePayload): Promise<Task> {
        return this.net.request<Task>(MSG.TASK_CREATE, payload);
    }

    update(payload: TaskUpdatePayload): Promise<Task> {
        return this.net.request<Task>(MSG.TASK_UPDATE, payload);
    }

    archive(taskId: string): Promise<Task> {
        return this.net.request<Task>(MSG.TASK_ARCHIVE, { id: taskId });
    }

    /** Moves the task (and its subtasks) off a failed worktree onto the project's main checkout. */
    disableFailedWorktree(taskId: string): Promise<Task> {
        return this.net.request<Task>(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId });
    }

    createAttribute(payload: AttrCreatePayload): Promise<Task> {
        return this.net.request<Task>(MSG.ATTR_CREATE, payload);
    }

    updateAttribute(payload: AttrUpdatePayload): Promise<Task> {
        return this.net.request<Task>(MSG.ATTR_UPDATE, payload);
    }

    deleteAttribute(payload: AttrDeletePayload): Promise<Task> {
        return this.net.request<Task>(MSG.ATTR_DELETE, payload);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.loadToken++;
        for (const dispose of this.disposers) dispose();
        this.disposers.length = 0;
        this.listeners.clear();
    }
}

export { TaskDetailStore, chronological };
