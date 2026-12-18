import type { MobileStoreState } from "@taskflow/mobile-core";
import {
    MSG,
    type SdkPendingAttentionKind,
    type SdkPendingRequestsChangedEvent,
    type SessionExitedEvent,
    type SessionRef,
    type SessionStatus,
    type SessionStatusEvent,
    type WsEvent,
} from "@taskflow/shared";

import { taskWorkspaceTitle } from "./session-lookup";
import { PROJECT_WORKSPACE_PREFIX } from "./sidebar-model";

export type AlertKind = SdkPendingAttentionKind | "waiting" | "exited";

export interface MobileAlert {
    id: string;
    kind: AlertKind;
    sessionId: string;
    workspaceId: string;
    text: string;
    /** The request that opened, for request alerts; the tap focuses its card while it's pending. */
    requestId: string | null;
    /** Exited alerts open the workspace: the session is gone. */
    target: "session" | "workspace";
}

export interface AlertDetector {
    /** Call before the store applies the event; `before` is the store as it was. */
    handle(event: WsEvent, before: MobileStoreState): void;
    /** AppState left "active" for "background": cancels every pending settle timer. */
    backgrounded(): void;
    /**
     * The socket reopened and the store reloads: hook statuses heard before may be stale (a turn
     * can start and end while offline), so CLI sessions go back to the snapshot's status, and
     * requests still waiting for their workspace are dropped.
     */
    resynced(): void;
    /**
     * The store's projects or tasks changed: a request that opened before its session's
     * workspace loaded alerts now, if the request is still pending.
     */
    ownersChanged(): void;
    /** Cancels pending settle timers; later handle() calls do nothing. */
    dispose(): void;
}

/** The backend sends `attention` just before the pending count when a request opens. */
export const ATTENTION_SETTLE_MS = 750;

/**
 * How long a request for a session the store doesn't list yet waits for its workspace: the
 * session started while the app was offline and the reload is still in flight.
 */
export const OWNER_WAIT_MS = 10_000;

interface Owner {
    type: SessionRef["type"];
    mode: "sdk" | "cli";
    workspaceId: string;
    title: string;
}

type OwnerSource = Pick<MobileStoreState, "projects" | "tasks">;

interface OwnerIndex {
    /** Sessions of the workspaces the sidebar shows: projects and top-level active tasks. */
    visible: Map<string, Owner>;
    /** Sessions of subtasks, which the sidebar doesn't show. */
    hidden: Set<string>;
}

function modeOf(ref: SessionRef): "sdk" | "cli" {
    return ref.mode === "sdk" ? "sdk" : "cli";
}

function buildOwnerIndex(source: OwnerSource): OwnerIndex {
    const visible = new Map<string, Owner>();
    const hidden = new Set<string>();
    const projectIds = new Set(source.projects.map((p) => p.id));
    for (const task of source.tasks) {
        if (task.parentId) {
            for (const ref of task.sessions) hidden.add(ref.id);
            continue;
        }
        // The sidebar lists a task under its project; until that loads, the task isn't shown.
        if (task.status !== "active" || !projectIds.has(task.projectId)) continue;
        const title = taskWorkspaceTitle(task);
        for (const ref of task.sessions) {
            visible.set(ref.id, { type: ref.type, mode: modeOf(ref), workspaceId: task.id, title });
        }
    }
    for (const project of source.projects) {
        for (const ref of project.sessions) {
            visible.set(ref.id, {
                type: ref.type,
                mode: modeOf(ref),
                workspaceId: `${PROJECT_WORKSPACE_PREFIX}${project.id}`,
                title: project.name,
            });
        }
    }
    return { visible, hidden };
}

const SUFFIX: Record<AlertKind, string> = {
    approval: "needs approval",
    question: "has a question",
    plan: "has a plan ready",
    waiting: "is waiting for you",
    exited: "exited",
};

function isAttentionKind(value: unknown): value is SdkPendingAttentionKind {
    return value === "approval" || value === "question" || value === "plan";
}

/**
 * Turns live events into foreground alerts for sessions that need the owner. Pure: timers,
 * foreground state and the store come in through `deps`.
 */
export function createAlertDetector(deps: {
    emit: (alert: MobileAlert) => void;
    getState: () => MobileStoreState;
    isForeground: () => boolean;
    schedule: (run: () => void, delayMs: number) => () => void;
    newId: () => string;
}): AlertDetector {
    let disposed = false;
    let indexSource: OwnerSource | null = null;
    let index: OwnerIndex = { visible: new Map(), hidden: new Set() };
    /** The last visible owner of each session, for labelling an exit after an explicit close. */
    const lastVisibleOwner = new Map<string, Owner>();
    /** CLI statuses from agent hooks only (no `source: "activity"`). */
    const hookStatusBySession = new Map<string, SessionStatus>();
    /**
     * CLI sessions whose store status said `working` (the snapshot, or the reload after a
     * reconnect) at some event before this app heard their hooks: the turn's start, if missed.
     */
    const snapshotWorking = new Set<string>();
    const settleTimers = new Map<string, () => void>();
    /** Requests whose session no workspace lists yet, by session; each expires on a timer. */
    const awaitingOwner = new Map<
        string,
        {
            kind: SdkPendingAttentionKind;
            /** Null once another request of the session closed: which one is unknown. */
            requestId: string | null;
            count: number;
            cancel: () => void;
        }
    >();

    const dropAwaiting = (sessionId: string) => {
        awaitingOwner.get(sessionId)?.cancel();
        awaitingOwner.delete(sessionId);
    };

    const dropAllAwaiting = () => {
        for (const entry of awaitingOwner.values()) entry.cancel();
        awaitingOwner.clear();
    };

    const indexFor = (source: OwnerSource): OwnerIndex => {
        if (
            indexSource === null ||
            indexSource.tasks !== source.tasks ||
            indexSource.projects !== source.projects
        ) {
            indexSource = { tasks: source.tasks, projects: source.projects };
            index = buildOwnerIndex(source);
        }
        return index;
    };

    const remember = (current: OwnerIndex) => {
        for (const [sessionId, owner] of current.visible) lastVisibleOwner.set(sessionId, owner);
        for (const sessionId of current.hidden) {
            if (!current.visible.has(sessionId)) lastVisibleOwner.delete(sessionId);
        }
    };

    const cancelSettle = (sessionId: string) => {
        const cancel = settleTimers.get(sessionId);
        if (!cancel) return;
        cancel();
        settleTimers.delete(sessionId);
    };

    const cancelAll = () => {
        for (const cancel of settleTimers.values()) cancel();
        settleTimers.clear();
    };

    const emit = (
        kind: AlertKind,
        sessionId: string,
        owner: Owner,
        requestId: string | null,
    ): void => {
        deps.emit({
            id: deps.newId(),
            kind,
            sessionId,
            workspaceId: owner.workspaceId,
            text: `${owner.type} in ${owner.title} ${SUFFIX[kind]}`,
            requestId,
            target: kind === "exited" ? "workspace" : "session",
        });
    };

    const settleWaiting = (sessionId: string) => {
        settleTimers.delete(sessionId);
        if (disposed || !deps.isForeground()) return;
        const state = deps.getState();
        const owner = indexFor(state).visible.get(sessionId);
        if (!owner) return;
        // A CLI terminal redraw sets the store's status to "working" without a new turn: only
        // the agent's hooks say whether the turn still waits.
        const waiting =
            owner.mode === "cli"
                ? hookStatusBySession.get(sessionId) === "attention"
                : state.sessionStatuses[sessionId] === "attention";
        if (!waiting || (state.pendingCountsBySession[sessionId] ?? 0) > 0) return;
        emit("waiting", sessionId, owner, null);
    };

    const onStatus = (
        payload: SessionStatusEvent,
        before: MobileStoreState,
        current: OwnerIndex,
    ) => {
        const { sessionId, status } = payload;
        // No status (SDK only): someone saw the outcome, so a pending waiting alert is moot.
        if (status === null) {
            hookStatusBySession.delete(sessionId);
            cancelSettle(sessionId);
            return;
        }
        const isCli = current.visible.get(sessionId)?.mode === "cli";
        // Until this app hears a CLI session's hooks (it connected mid-turn, or reconnected),
        // the store's status stands in for the missed start: the snapshot, or the reload once
        // it lands. Read it at every event, before an activity status overwrites it.
        if (
            isCli &&
            !hookStatusBySession.has(sessionId) &&
            before.sessionStatuses[sessionId] === "working"
        ) {
            snapshotWorking.add(sessionId);
        }
        // Activity-derived statuses (terminal output, quiet spells) update the pill only: they
        // neither alert nor cancel a waiting alert.
        if (payload.source === "activity") return;
        const previousHook = hookStatusBySession.get(sessionId);
        const missedStart = snapshotWorking.has(sessionId);
        hookStatusBySession.set(sessionId, status);
        snapshotWorking.delete(sessionId);
        if (status !== "attention") {
            cancelSettle(sessionId);
            return;
        }
        const owner = current.visible.get(sessionId);
        if (!owner || !deps.isForeground()) return;
        const wasWorking =
            owner.mode === "cli"
                ? previousHook === "working" || (previousHook === undefined && missedStart)
                : before.sessionStatuses[sessionId] === "working";
        // A pending request blocks the alert, but only at the settle check: a count from
        // before a reconnect may be cleared by the reload in the meantime.
        if (!wasWorking) return;
        cancelSettle(sessionId);
        settleTimers.set(
            sessionId,
            deps.schedule(() => settleWaiting(sessionId), ATTENTION_SETTLE_MS),
        );
    };

    return {
        handle(event, before) {
            if (disposed) return;
            const current = indexFor(before);
            remember(current);
            switch (event.type) {
                case MSG.SDK_PENDING_REQUESTS_CHANGED: {
                    const payload = event.payload as SdkPendingRequestsChangedEvent | null;
                    if (!payload || typeof payload.sessionId !== "string") return;
                    const { sessionId } = payload;
                    const awaiting = awaitingOwner.get(sessionId);
                    if (awaiting) {
                        if (!(payload.count > 0)) dropAwaiting(sessionId);
                        else if (payload.count < awaiting.count) {
                            // A request closed; the event doesn't say which one.
                            awaiting.requestId = null;
                            if (payload.kind) awaiting.kind = payload.kind;
                        }
                        if (payload.count > 0) awaiting.count = payload.count;
                    }
                    if (!isAttentionKind(payload.openedKind)) return;
                    cancelSettle(sessionId);
                    if (!deps.isForeground()) return;
                    const owner = current.visible.get(sessionId);
                    if (!owner) {
                        if (current.hidden.has(sessionId)) return;
                        dropAwaiting(sessionId);
                        awaitingOwner.set(sessionId, {
                            kind: payload.openedKind,
                            requestId: payload.openedRequestId ?? null,
                            count: payload.count,
                            cancel: deps.schedule(
                                () => awaitingOwner.delete(sessionId),
                                OWNER_WAIT_MS,
                            ),
                        });
                        return;
                    }
                    emit(
                        payload.openedKind,
                        payload.sessionId,
                        owner,
                        payload.openedRequestId ?? null,
                    );
                    return;
                }
                case MSG.SESSION_STATUS: {
                    const payload = event.payload as SessionStatusEvent | null;
                    if (!payload || typeof payload.sessionId !== "string") return;
                    onStatus(payload, before, current);
                    return;
                }
                case MSG.SESSION_EXITED: {
                    const payload = event.payload as SessionExitedEvent | null;
                    if (!payload || typeof payload.sessionId !== "string") return;
                    const { sessionId } = payload;
                    cancelSettle(sessionId);
                    dropAwaiting(sessionId);
                    hookStatusBySession.delete(sessionId);
                    snapshotWorking.delete(sessionId);
                    const owner = current.hidden.has(sessionId)
                        ? undefined
                        : (current.visible.get(sessionId) ?? lastVisibleOwner.get(sessionId));
                    lastVisibleOwner.delete(sessionId);
                    if (owner && deps.isForeground()) emit("exited", sessionId, owner, null);
                    return;
                }
                default:
                    return;
            }
        },
        backgrounded() {
            cancelAll();
            dropAllAwaiting();
        },
        resynced() {
            hookStatusBySession.clear();
            snapshotWorking.clear();
            // Held requests may have closed while offline; the reload can't tell this app which.
            dropAllAwaiting();
        },
        ownersChanged() {
            if (disposed || awaitingOwner.size === 0) return;
            const state = deps.getState();
            const current = indexFor(state);
            remember(current);
            for (const [sessionId, entry] of [...awaitingOwner]) {
                if (current.hidden.has(sessionId)) {
                    dropAwaiting(sessionId);
                    continue;
                }
                const owner = current.visible.get(sessionId);
                if (!owner) continue;
                dropAwaiting(sessionId);
                if (!deps.isForeground()) continue;
                if ((state.pendingCountsBySession[sessionId] ?? 0) === 0) continue;
                emit(entry.kind, sessionId, owner, entry.requestId);
            }
        },
        dispose() {
            disposed = true;
            cancelAll();
            dropAllAwaiting();
            lastVisibleOwner.clear();
            hookStatusBySession.clear();
            snapshotWorking.clear();
        },
    };
}
