import { create } from "zustand";
import {
    getWorktreeState,
    isUnsupportedRequest,
    MSG,
    type ActionDefinition,
    type AgentAvailability,
    type AgentListResponse,
    type AppSettings,
    type ChangeStats,
    type ChangeStatsEvent,
    type FlowActionsListResponse,
    type MasterSessionsListResponse,
    type Project,
    type ProjectListResponse,
    type SdkPendingApprovalRequest,
    type SdkPendingAttentionKind,
    type SdkPendingRequestsChangedEvent,
    type SdkPendingRequestsListResponse,
    type SessionExitedEvent,
    type SessionRef,
    type SessionStatus,
    type SessionStatusEvent,
    type SettingsUpdatedEvent,
    type Task,
    type TaskListResponse,
    type TaskUpdatePayload,
    type UnseenOutcome,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

export interface MobileStoreState {
    projects: Project[];
    tasks: Task[];
    archivedTasks: Task[];
    /** Null until they load, and on a machine whose Taskflow doesn't offer them to phones. */
    masterSessions: SessionRef[] | null;
    agents: AgentAvailability[];
    /** Empty until loaded, and on a machine too old to give them to a phone. */
    actions: ActionDefinition[];
    settings: AppSettings | null;
    changeStats: Record<string, ChangeStats | null>;
    sessionStatuses: Record<string, SessionStatus>;
    /** SDK sessions' unseen outcomes (see `SessionStatusEvent.outcome`). */
    sessionOutcomes: Record<string, UnseenOutcome>;
    pendingCountsBySession: Record<string, number>;
    pendingKindBySession: Record<string, SdkPendingAttentionKind>;
    /** ISO time each session's oldest open request opened; absent when the backend didn't send it. */
    pendingSinceBySession: Record<string, string>;
    /** The oldest open requests that a list can show with their buttons. */
    pendingApprovalBySession: Record<string, SdkPendingApprovalRequest>;
    loading: boolean;
    initialLoaded: boolean;
    loadError: string | null;
    /** How many loads brought every list with chats, so a waiting tap sees the next one. */
    listLoads: number;
    loadInitialData: (transport: SdkTransport) => Promise<void>;
    /** Reloads the tasks and the master sessions. */
    refreshTasks: (transport: SdkTransport) => Promise<void>;
    /** Resolves false when the request failed; the list then stays as it is. */
    refreshActions: (transport: SdkTransport) => Promise<boolean>;
    /** Resolves true on success, false when the request failed (the error stays non-fatal). */
    loadArchivedTasks: (transport: SdkTransport) => Promise<boolean>;
    applyEvent: (event: WsEvent) => void;
    upsertTask: (task: Task) => void;
    /** Shows it at once, and takes it back when the machine refuses. */
    setTaskCollapsed: (
        transport: SdkTransport,
        taskId: string,
        collapsed: boolean,
    ) => Promise<void>;
    reset: () => void;
}

function isProject(value: unknown): value is Project {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as Project).id === "string" &&
        typeof (value as Project).path === "string"
    );
}

function isTask(value: unknown): value is Task {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as Task).id === "string" &&
        typeof (value as Task).projectId === "string"
    );
}

function omitKey<T>(record: Record<string, T>, keyToOmit: string): Record<string, T> {
    if (!(keyToOmit in record)) return record;
    const next: Record<string, T> = {};
    for (const [k, v] of Object.entries(record)) {
        if (k !== keyToOmit) {
            next[k] = v;
        }
    }
    return next;
}

function omitKeys<T>(
    record: Record<string, T>,
    keysToOmit: ReadonlySet<string>,
): Record<string, T> {
    if (keysToOmit.size === 0) return record;
    let changed = false;
    const next: Record<string, T> = {};
    for (const [k, v] of Object.entries(record)) {
        if (keysToOmit.has(k)) {
            changed = true;
        } else {
            next[k] = v;
        }
    }
    return changed ? next : record;
}

function taskOwnsWorktreeStats(task: Task): boolean {
    if (task.status !== "active") return false;
    const state = getWorktreeState(task.worktree);
    return state === "ready" || state === "pending";
}

function pruneChangeStatsForTasks(
    changeStats: Record<string, ChangeStats | null>,
    tasks: readonly Task[],
    archivedTasks: readonly Task[],
    extraDropIds: readonly string[] = [],
): Record<string, ChangeStats | null> {
    const ownedIds = new Set<string>();
    const drop = new Set<string>(extraDropIds);
    for (const task of tasks) {
        if (taskOwnsWorktreeStats(task)) ownedIds.add(task.id);
        else drop.add(task.id);
    }
    for (const task of archivedTasks) {
        if (!ownedIds.has(task.id)) drop.add(task.id);
    }
    return omitKeys(changeStats, drop);
}

function upsertById<T extends { id: string }>(items: readonly T[], item: T): T[] {
    const idx = items.findIndex((existing) => existing.id === item.id);
    if (idx === -1) return [...items, item];
    const next = [...items];
    next[idx] = item;
    return next;
}

function orderByIds<T extends { id: string }>(items: readonly T[], orderedIds: string[]): T[] {
    const map = new Map(items.map((item) => [item.id, item]));
    const ordered: T[] = [];
    for (const id of orderedIds) {
        const found = map.get(id);
        if (found) {
            ordered.push(found);
            map.delete(id);
        }
    }
    for (const rest of map.values()) {
        ordered.push(rest);
    }
    return ordered;
}

function applyTaskEventToLists(
    tasks: Task[],
    archivedTasks: Task[],
    event: WsEvent,
): { tasks: Task[]; archivedTasks: Task[] } {
    if (event.type === MSG.TASK_CREATED) {
        if (!isTask(event.payload)) return { tasks, archivedTasks };
        const created = event.payload;
        return {
            tasks: upsertById(tasks, created),
            archivedTasks: archivedTasks.filter((item) => item.id !== created.id),
        };
    }

    if (event.type === MSG.TASK_UPDATED) {
        if (!isTask(event.payload)) return { tasks, archivedTasks };
        const task = event.payload;
        if (task.status === "archived") {
            let nextTasks = tasks.filter((item) => item.id !== task.id);
            let nextArchived = upsertById(archivedTasks, task);
            // Reconcile parent archive cascade when CLI HTTP routes broadcast only the parent.
            if (!task.parentId) {
                const cascadingSubtasks = nextTasks.filter((item) => item.parentId === task.id);
                if (cascadingSubtasks.length > 0) {
                    nextTasks = nextTasks.filter((item) => item.parentId !== task.id);
                    for (const sub of cascadingSubtasks) {
                        nextArchived = upsertById(nextArchived, {
                            ...sub,
                            status: "archived",
                            archivedAt: task.archivedAt,
                        });
                    }
                }
            }
            return { tasks: nextTasks, archivedTasks: nextArchived };
        }

        const wasParentArchived =
            !task.parentId && archivedTasks.some((item) => item.id === task.id);
        let nextTasks = upsertById(tasks, task);
        let nextArchived = archivedTasks.filter((item) => item.id !== task.id);
        // Only cascade-restore subtasks when the parent itself transitioned out of archive,
        // never on ordinary updates (such as renames) to an already-active parent.
        if (wasParentArchived) {
            const restoredSubtasks = nextArchived.filter((item) => item.parentId === task.id);
            if (restoredSubtasks.length > 0) {
                nextArchived = nextArchived.filter((item) => item.parentId !== task.id);
                for (const sub of restoredSubtasks) {
                    nextTasks = upsertById(nextTasks, {
                        ...sub,
                        status: "active",
                        archivedAt: null,
                    });
                }
            }
        }
        return { tasks: nextTasks, archivedTasks: nextArchived };
    }

    if (event.type === MSG.TASK_DELETED) {
        const payload = event.payload as { id?: unknown } | null;
        if (!payload || typeof payload.id !== "string") return { tasks, archivedTasks };
        const taskId = payload.id;
        return {
            tasks: tasks.filter((task) => task.id !== taskId && task.parentId !== taskId),
            archivedTasks: archivedTasks.filter(
                (task) => task.id !== taskId && task.parentId !== taskId,
            ),
        };
    }

    if (event.type === MSG.PROJECT_REMOVED) {
        const payload = event.payload as { id?: unknown } | null;
        if (!payload || typeof payload.id !== "string") return { tasks, archivedTasks };
        const projectId = payload.id;
        return {
            tasks: tasks.filter((task) => task.projectId !== projectId),
            archivedTasks: archivedTasks.filter((task) => task.projectId !== projectId),
        };
    }

    return { tasks, archivedTasks };
}

function applyProjectEventToList(projects: Project[], event: WsEvent): Project[] {
    if (event.type === MSG.PROJECT_CREATED || event.type === MSG.PROJECT_UPDATED) {
        if (!isProject(event.payload)) return projects;
        return upsertById(projects, event.payload);
    }
    if (event.type === MSG.PROJECT_REMOVED) {
        const payload = event.payload as { id?: unknown } | null;
        if (!payload || typeof payload.id !== "string") return projects;
        return projects.filter((project) => project.id !== payload.id);
    }
    if (event.type === MSG.PROJECT_REORDERED) {
        const payload = event.payload as { orderedIds?: unknown } | null;
        if (!payload || !Array.isArray(payload.orderedIds)) return projects;
        const ids = payload.orderedIds.filter((id): id is string => typeof id === "string");
        return orderByIds(projects, ids);
    }
    return projects;
}

function isPendingAttentionKind(value: unknown): value is SdkPendingAttentionKind {
    return value === "approval" || value === "question" || value === "plan";
}

interface SessionSlices {
    sessionStatuses: Record<string, SessionStatus>;
    sessionOutcomes: Record<string, UnseenOutcome>;
    pendingCountsBySession: Record<string, number>;
    pendingKindBySession: Record<string, SdkPendingAttentionKind>;
    pendingSinceBySession: Record<string, string>;
    pendingApprovalBySession: Record<string, SdkPendingApprovalRequest>;
}

function seedOutcomes({
    outcomes = {},
    outcomeTimes = {},
}: SdkPendingRequestsListResponse): Record<string, UnseenOutcome> {
    return Object.fromEntries(
        Object.entries(outcomes).map(([sessionId, id]) => [
            sessionId,
            { id, at: outcomeTimes[sessionId] ?? null },
        ]),
    );
}

function applySessionStatusEvent(slices: SessionSlices, event: WsEvent): SessionSlices {
    if (event.type === MSG.SESSION_STATUS) {
        const payload = event.payload as SessionStatusEvent | null;
        if (!payload || typeof payload.sessionId !== "string") return slices;
        const { sessionId } = payload;
        let { sessionOutcomes } = slices;
        // No `outcome` key means an older backend or a CLI session: leave the outcome alone.
        if ("outcome" in payload) {
            sessionOutcomes =
                typeof payload.outcome === "string"
                    ? {
                          ...sessionOutcomes,
                          [sessionId]: { id: payload.outcome, at: payload.outcomeAt ?? null },
                      }
                    : omitKey(sessionOutcomes, sessionId);
        }
        return {
            ...slices,
            sessionStatuses:
                payload.status === null
                    ? omitKey(slices.sessionStatuses, sessionId)
                    : { ...slices.sessionStatuses, [sessionId]: payload.status },
            sessionOutcomes,
        };
    }
    if (event.type === MSG.SESSION_EXITED) {
        const payload = event.payload as SessionExitedEvent | null;
        if (!payload || typeof payload.sessionId !== "string") return slices;
        return {
            sessionStatuses: omitKey(slices.sessionStatuses, payload.sessionId),
            sessionOutcomes: omitKey(slices.sessionOutcomes, payload.sessionId),
            pendingCountsBySession: omitKey(slices.pendingCountsBySession, payload.sessionId),
            pendingKindBySession: omitKey(slices.pendingKindBySession, payload.sessionId),
            pendingSinceBySession: omitKey(slices.pendingSinceBySession, payload.sessionId),
            pendingApprovalBySession: omitKey(slices.pendingApprovalBySession, payload.sessionId),
        };
    }
    if (event.type === MSG.SDK_PENDING_REQUESTS_CHANGED) {
        const payload = event.payload as SdkPendingRequestsChangedEvent | null;
        if (
            !payload ||
            typeof payload.sessionId !== "string" ||
            typeof payload.count !== "number"
        ) {
            return slices;
        }
        return {
            ...slices,
            pendingCountsBySession:
                payload.count > 0
                    ? { ...slices.pendingCountsBySession, [payload.sessionId]: payload.count }
                    : omitKey(slices.pendingCountsBySession, payload.sessionId),
            pendingKindBySession:
                payload.count > 0 && isPendingAttentionKind(payload.kind)
                    ? { ...slices.pendingKindBySession, [payload.sessionId]: payload.kind }
                    : omitKey(slices.pendingKindBySession, payload.sessionId),
            pendingSinceBySession:
                payload.count > 0 && typeof payload.since === "string"
                    ? { ...slices.pendingSinceBySession, [payload.sessionId]: payload.since }
                    : omitKey(slices.pendingSinceBySession, payload.sessionId),
            pendingApprovalBySession:
                payload.count > 0 && payload.approval
                    ? { ...slices.pendingApprovalBySession, [payload.sessionId]: payload.approval }
                    : omitKey(slices.pendingApprovalBySession, payload.sessionId),
        };
    }
    return slices;
}

const initialState = {
    projects: [] as Project[],
    tasks: [] as Task[],
    archivedTasks: [] as Task[],
    masterSessions: null as SessionRef[] | null,
    agents: [] as AgentAvailability[],
    actions: [] as ActionDefinition[],
    settings: null as AppSettings | null,
    changeStats: {} as Record<string, ChangeStats | null>,
    sessionStatuses: {} as Record<string, SessionStatus>,
    sessionOutcomes: {} as Record<string, UnseenOutcome>,
    pendingCountsBySession: {} as Record<string, number>,
    pendingKindBySession: {} as Record<string, SdkPendingAttentionKind>,
    pendingSinceBySession: {} as Record<string, string>,
    pendingApprovalBySession: {} as Record<string, SdkPendingApprovalRequest>,
    loading: false,
    initialLoaded: false,
    loadError: null as string | null,
    listLoads: 0,
};

let loadGeneration = 0;
let archivedLoadGeneration = 0;
let archivedTaskBuffer: WsEvent[] | null = null;
let taskRefreshGeneration = 0;
let taskListClock = 0;
let taskListShown = 0;
let actionsRequest = 0;
/** The latest request whose answer is in the store, or was sent to an earlier machine. */
let actionsAnswered = 0;
let taskRefreshBuffer: WsEvent[] | null = null;

interface CollapseChange {
    wanted: boolean;
    /** What the machine has; a refused change goes back to it. */
    saved: boolean;
    /** Settles once the machine has what is wanted, or refused it. */
    done: Promise<void>;
}

/** Tasks being collapsed or expanded, one request at a time each, so that the last tap wins. */
const collapseChanges = new Map<string, CollapseChange>();

/** A change that is still being saved stays shown when the machine sends the task meanwhile. */
function keepWantedCollapse(event: WsEvent): WsEvent {
    if (event.type !== MSG.TASK_UPDATED || !isTask(event.payload)) return event;
    const change = collapseChanges.get(event.payload.id);
    if (!change) return event;
    change.saved = event.payload.collapsed === true;
    return { ...event, payload: { ...event.payload, collapsed: change.wanted } };
}

/**
 * Every master list is the whole list, so the newest one wins: a request counts from when it is
 * sent, a broadcast from when it arrives.
 */
let masterListClock = 0;
let masterListShown = 0;

interface InFlightBuffers {
    gen: number;
    projects: WsEvent[] | null;
    tasks: WsEvent[] | null;
    sessionStatus: WsEvent[] | null;
}

let activeBuffers: InFlightBuffers | null = null;

/** Shows the answer unless a newer list is already shown. */
async function loadMasterSessions(
    transport: SdkTransport,
    show: (masterSessions: SessionRef[] | null) => void,
): Promise<void> {
    const asked = ++masterListClock;
    const sessions = await transport
        .sendRequest<MasterSessionsListResponse>(MSG.MASTER_SESSIONS_LIST, {})
        .then(
            (res) => res.sessions,
            (error: unknown) => {
                if (isUnsupportedRequest(error, MSG.MASTER_SESSIONS_LIST)) return null;
                throw error;
            },
        );
    // Compared and shown in one step: a broadcast or a reset could come between two.
    if (asked < masterListShown) return;
    masterListShown = asked;
    show(sessions);
}

export const useMobileStore = create<MobileStoreState>((set, get) => ({
    ...initialState,

    async loadInitialData(transport) {
        const gen = ++loadGeneration;
        const buffers: InFlightBuffers = {
            gen,
            projects: [],
            tasks: [],
            sessionStatus: [],
        };
        activeBuffers = buffers;
        set({ loading: true, loadError: null });
        // Not awaited: the connection works without them.
        void get().refreshActions(transport);
        try {
            // Commit each slice as soon as its response arrives AND replay live events
            // observed while that list request was in flight so concurrent server writes
            // cannot be overwritten by a stale list scan.
            const lists = Promise.all([
                transport.sendRequest<ProjectListResponse>(MSG.PROJECT_LIST, {}).then((res) => {
                    if (gen !== loadGeneration) return;
                    const replayed = buffers.projects ?? [];
                    buffers.projects = null;
                    let nextProjects = res.projects ?? [];
                    for (const ev of replayed) {
                        nextProjects = applyProjectEventToList(nextProjects, ev);
                    }
                    set({ projects: nextProjects });
                }),
                (() => {
                    const taskAsked = ++taskListClock;
                    return transport
                        .sendRequest<TaskListResponse>(MSG.TASK_LIST, {})
                        .then((res) => {
                            if (gen !== loadGeneration) return;
                            const replayed = buffers.tasks ?? [];
                            buffers.tasks = null;
                            if (taskAsked < taskListShown) return;
                            taskListShown = taskAsked;
                            set((state) => {
                                let nextTasks = res.tasks ?? [];
                                const activeIds = new Set(nextTasks.map((t) => t.id));
                                let nextArchived = state.archivedTasks.filter(
                                    (t) => !activeIds.has(t.id),
                                );
                                for (const ev of replayed) {
                                    const updated = applyTaskEventToLists(
                                        nextTasks,
                                        nextArchived,
                                        ev,
                                    );
                                    nextTasks = updated.tasks;
                                    nextArchived = updated.archivedTasks;
                                }
                                return {
                                    tasks: nextTasks,
                                    archivedTasks: nextArchived,
                                    changeStats: pruneChangeStatsForTasks(
                                        state.changeStats,
                                        nextTasks,
                                        nextArchived,
                                    ),
                                };
                            });
                        });
                })(),
                loadMasterSessions(transport, (masterSessions) => set({ masterSessions })),
            ]).then(() => {
                if (gen !== loadGeneration) return;
                set((state) => ({ listLoads: state.listLoads + 1 }));
            });
            await Promise.all([
                lists,
                transport.sendRequest<AgentListResponse>(MSG.AGENTS_LIST, {}).then((res) => {
                    if (gen !== loadGeneration) return;
                    set({ agents: res.agents ?? [] });
                }),
                transport.sendRequest<AppSettings>(MSG.SETTINGS_GET, {}).then((res) => {
                    if (gen !== loadGeneration) return;
                    set({ settings: res ?? null });
                }),
                transport
                    .sendRequest<SdkPendingRequestsListResponse>(MSG.SDK_PENDING_REQUESTS_LIST, {})
                    .then((res) => {
                        if (gen !== loadGeneration) return;
                        const replayed = buffers.sessionStatus ?? [];
                        buffers.sessionStatus = null;
                        let next: SessionSlices = {
                            sessionStatuses: res.statuses ? { ...res.statuses } : {},
                            sessionOutcomes: seedOutcomes(res),
                            pendingCountsBySession: res.counts ? { ...res.counts } : {},
                            pendingKindBySession: res.kinds ? { ...res.kinds } : {},
                            pendingSinceBySession: res.since ? { ...res.since } : {},
                            pendingApprovalBySession: res.approvals ? { ...res.approvals } : {},
                        };
                        for (const ev of replayed) {
                            next = applySessionStatusEvent(next, ev);
                        }
                        set(next);
                    }),
            ]);
            if (gen !== loadGeneration) return;
            if (activeBuffers === buffers) activeBuffers = null;
            set({
                loading: false,
                initialLoaded: true,
                loadError: null,
            });
        } catch (err) {
            if (gen !== loadGeneration) return;
            if (activeBuffers === buffers) activeBuffers = null;
            set({
                loading: false,
                loadError: err instanceof Error ? err.message : "Failed to load workspace data",
            });
        }
    },

    async refreshActions(transport) {
        const request = ++actionsRequest;
        try {
            const res = await transport.sendRequest<FlowActionsListResponse>(
                MSG.FLOW_ACTIONS_LIST,
                {},
            );
            // A newer answer, or another machine, owns the list; this request itself succeeded.
            if (request <= actionsAnswered) return true;
            actionsAnswered = request;
            set({ actions: res.actions ?? [] });
            return true;
        } catch {
            // An older machine refuses the list, and a dropped connection reloads it.
            return false;
        }
    },

    async refreshTasks(transport) {
        const gen = ++taskRefreshGeneration;
        const asked = ++taskListClock;
        const buffer: WsEvent[] = [];
        taskRefreshBuffer = buffer;
        const masterRefresh = loadMasterSessions(transport, (masterSessions) =>
            set({ masterSessions }),
        ).catch(() => {
            // Like the tasks below: what is shown stays.
        });
        try {
            const res = await transport.sendRequest<TaskListResponse>(MSG.TASK_LIST, {});
            if (gen !== taskRefreshGeneration) return;
            if (taskRefreshBuffer === buffer) taskRefreshBuffer = null;
            if (asked < taskListShown) return;
            taskListShown = asked;
            set((state) => {
                let nextTasks = res.tasks ?? [];
                const activeIds = new Set(nextTasks.map((t) => t.id));
                let nextArchived = state.archivedTasks.filter((t) => !activeIds.has(t.id));
                for (const ev of buffer) {
                    const updated = applyTaskEventToLists(nextTasks, nextArchived, ev);
                    nextTasks = updated.tasks;
                    nextArchived = updated.archivedTasks;
                }
                return {
                    tasks: nextTasks,
                    archivedTasks: nextArchived,
                    changeStats: pruneChangeStatsForTasks(
                        state.changeStats,
                        nextTasks,
                        nextArchived,
                    ),
                };
            });
        } catch {
            if (taskRefreshBuffer === buffer) taskRefreshBuffer = null;
        } finally {
            await masterRefresh;
        }
    },

    async loadArchivedTasks(transport) {
        const gen = ++archivedLoadGeneration;
        const tasksAtStart = get().tasks;
        const buffer: WsEvent[] = [];
        archivedTaskBuffer = buffer;
        try {
            const res = await transport.sendRequest<TaskListResponse>(MSG.TASK_LIST_ARCHIVED, {});
            // A newer load owns the list; this request itself succeeded.
            if (gen !== archivedLoadGeneration) return true;
            if (archivedTaskBuffer === buffer) archivedTaskBuffer = null;
            set(() => {
                let nextTasks = tasksAtStart;
                let nextArchived = res.tasks ?? [];
                for (const ev of buffer) {
                    const updated = applyTaskEventToLists(nextTasks, nextArchived, ev);
                    nextTasks = updated.tasks;
                    nextArchived = updated.archivedTasks;
                }
                return { archivedTasks: nextArchived };
            });
            return true;
        } catch {
            if (archivedTaskBuffer === buffer) archivedTaskBuffer = null;
            // Non-fatal: active tasks remain available even if archived listing fails.
            return false;
        }
    },

    async setTaskCollapsed(transport, taskId, collapsed) {
        const saved = get().tasks.find((task) => task.id === taskId)?.collapsed === true;
        const show = (value: boolean) =>
            set((state) => ({
                tasks: state.tasks.map((task) =>
                    task.id === taskId ? { ...task, collapsed: value } : task,
                ),
            }));
        show(collapsed);
        const pending = collapseChanges.get(taskId);
        if (pending) {
            pending.wanted = collapsed;
            return pending.done;
        }
        const change: CollapseChange = {
            wanted: collapsed,
            saved,
            done: Promise.resolve(),
        };
        const isCurrent = () => collapseChanges.get(taskId) === change;
        const save = async (): Promise<void> => {
            try {
                for (;;) {
                    const sent = change.wanted;
                    const payload: TaskUpdatePayload = { id: taskId, collapsed: sent };
                    const task = await transport.sendRequest<Task>(MSG.TASK_UPDATE, payload);
                    if (!isCurrent()) return;
                    change.saved = sent;
                    if (change.wanted !== sent) continue;
                    collapseChanges.delete(taskId);
                    get().applyEvent({ type: MSG.TASK_UPDATED, payload: task });
                    return;
                }
            } catch (error) {
                if (!isCurrent()) return;
                collapseChanges.delete(taskId);
                show(change.saved);
                throw error;
            }
        };
        collapseChanges.set(taskId, change);
        change.done = save();
        return change.done;
    },

    upsertTask(task) {
        set((state) => {
            const nextChangeStats = taskOwnsWorktreeStats(task)
                ? state.changeStats
                : omitKey(state.changeStats, task.id);
            if (task.status === "archived") {
                return {
                    tasks: state.tasks.filter((item) => item.id !== task.id),
                    archivedTasks: upsertById(state.archivedTasks, task),
                    changeStats: nextChangeStats,
                };
            }
            return {
                tasks: upsertById(state.tasks, task),
                archivedTasks: state.archivedTasks.filter((item) => item.id !== task.id),
                changeStats: nextChangeStats,
            };
        });
    },

    applyEvent(event) {
        switch (event.type) {
            case MSG.PROJECT_CREATED:
            case MSG.PROJECT_UPDATED:
            case MSG.PROJECT_REORDERED: {
                activeBuffers?.projects?.push(event);
                set((state) => ({
                    projects: applyProjectEventToList(state.projects, event),
                }));
                return;
            }
            case MSG.PROJECT_REMOVED: {
                activeBuffers?.projects?.push(event);
                activeBuffers?.tasks?.push(event);
                taskRefreshBuffer?.push(event);
                archivedTaskBuffer?.push(event);
                const payload = event.payload as { id?: unknown } | null;
                if (!payload || typeof payload.id !== "string") return;
                const projectId = payload.id;
                set((state) => {
                    const dropIds = new Set<string>([projectId]);
                    for (const t of state.tasks) {
                        if (t.projectId === projectId) dropIds.add(t.id);
                    }
                    for (const t of state.archivedTasks) {
                        if (t.projectId === projectId) dropIds.add(t.id);
                    }
                    const updated = applyTaskEventToLists(state.tasks, state.archivedTasks, event);
                    return {
                        projects: applyProjectEventToList(state.projects, event),
                        ...updated,
                        changeStats: omitKeys(state.changeStats, dropIds),
                    };
                });
                return;
            }
            case MSG.TASK_CREATED:
            case MSG.TASK_UPDATED:
            case MSG.TASK_DELETED: {
                activeBuffers?.tasks?.push(event);
                taskRefreshBuffer?.push(event);
                archivedTaskBuffer?.push(event);
                const shown = keepWantedCollapse(event);
                set((state) => {
                    const updated = applyTaskEventToLists(state.tasks, state.archivedTasks, shown);
                    const dropIds = new Set<string>();
                    if (event.type === MSG.TASK_DELETED) {
                        const payload = event.payload as { id?: unknown } | null;
                        if (payload && typeof payload.id === "string") {
                            dropIds.add(payload.id);
                            for (const t of state.tasks) {
                                if (t.parentId === payload.id) dropIds.add(t.id);
                            }
                            for (const t of state.archivedTasks) {
                                if (t.parentId === payload.id) dropIds.add(t.id);
                            }
                        }
                    } else if (isTask(event.payload)) {
                        const task = event.payload;
                        if (!taskOwnsWorktreeStats(task)) {
                            dropIds.add(task.id);
                        }
                        if (task.status === "archived" && !task.parentId) {
                            for (const t of state.tasks) {
                                if (t.parentId === task.id) dropIds.add(t.id);
                            }
                        }
                    }
                    return {
                        ...updated,
                        changeStats: omitKeys(state.changeStats, dropIds),
                    };
                });
                return;
            }
            case MSG.MASTER_SESSIONS_LIST: {
                const payload = event.payload as MasterSessionsListResponse | null;
                if (!payload || !Array.isArray(payload.sessions)) return;
                masterListShown = ++masterListClock;
                set({ masterSessions: payload.sessions });
                return;
            }
            case MSG.SESSION_STATUS:
            case MSG.SESSION_EXITED:
            case MSG.SDK_PENDING_REQUESTS_CHANGED: {
                activeBuffers?.sessionStatus?.push(event);
                set((state) =>
                    applySessionStatusEvent(
                        {
                            sessionStatuses: state.sessionStatuses,
                            sessionOutcomes: state.sessionOutcomes,
                            pendingCountsBySession: state.pendingCountsBySession,
                            pendingKindBySession: state.pendingKindBySession,
                            pendingSinceBySession: state.pendingSinceBySession,
                            pendingApprovalBySession: state.pendingApprovalBySession,
                        },
                        event,
                    ),
                );
                return;
            }
            case MSG.GIT_CHANGE_STATS: {
                const payload = event.payload as ChangeStatsEvent | null;
                if (!payload || typeof payload.targetId !== "string" || !("stats" in payload)) {
                    return;
                }
                set((state) => ({
                    changeStats: {
                        ...state.changeStats,
                        [payload.targetId]: payload.stats ?? null,
                    },
                }));
                return;
            }
            case MSG.SETTINGS_UPDATED: {
                const payload = event.payload as SettingsUpdatedEvent | null;
                if (!payload?.settings) return;
                set({ settings: payload.settings });
                return;
            }
            default:
                return;
        }
    },

    reset() {
        loadGeneration += 1;
        archivedLoadGeneration += 1;
        taskRefreshGeneration += 1;
        taskListShown = ++taskListClock;
        actionsAnswered = actionsRequest;
        activeBuffers = null;
        archivedTaskBuffer = null;
        taskRefreshBuffer = null;
        collapseChanges.clear();
        masterListShown = ++masterListClock;
        set({ ...initialState });
    },
}));
