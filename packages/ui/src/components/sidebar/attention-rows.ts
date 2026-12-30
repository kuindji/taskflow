import {
    attentionOf,
    isAgentType,
    sortByAttention,
    type Attention,
    type AgentType,
    type Project,
    type SessionOwnerRef,
    type SessionRef,
    type SessionStatus,
    type Task,
    type UnseenOutcome,
} from "@taskflow/shared";
import { makeSdkSessionKey } from "@taskflow/session-ui/core";
import type { Scoped } from "@/lib/backend-scope";
import type { MachineState } from "@/stores/backend-store";
import { normalizeSessionLabel, type PendingRequests, type Tab } from "@/stores/session-helpers";

export interface AttentionRow {
    backendId: string;
    owner: SessionOwnerRef;
    sessionId: string;
    type: AgentType;
    label: string;
    /** "Project / Task", "Project" or "Master Workspace"; after "Machine · " when rows span machines. */
    place: string;
    attention: Attention;
}

export interface AttentionSources {
    projects: readonly Scoped<Project>[];
    tasks: readonly Scoped<Task>[];
    /** The primary machine's Master chats: the "master" workspace's tabs, both panes. */
    masterTabs: readonly Tab[];
    primaryId: string | null;
    liveIds: readonly string[];
    machines: readonly Pick<MachineState, "id" | "displayName">[];
    sessionStatus: Partial<Record<string, SessionStatus>>;
    pending: Record<string, PendingRequests>;
    outcomes: Record<string, UnseenOutcome>;
    /** ISO time of each listed unsent answer, by `makeSdkSessionKey`. */
    unsentSince: Record<string, string>;
}

/** An agent session of a live machine, as a chat or in a terminal, with where it is. */
export interface OpenChat extends Pick<
    AttentionRow,
    "backendId" | "owner" | "sessionId" | "type" | "label"
> {
    session: Pick<SessionRef, "mode" | "state">;
    /** Null for a tab that doesn't know it yet. */
    createdAt: string | null;
    attention: Attention | null;
    /** Null for a Master chat. */
    project: Scoped<Project> | null;
    task: Scoped<Task> | null;
}

export const MASTER_PLACE = "Master Workspace";

export function taskTitle(task: Pick<Task, "title" | "description">): string {
    return task.title || task.description || "Untitled";
}

/** The machine's name for a row, or null while all rows are of one machine. */
export function machineNames(
    rows: readonly { backendId: string }[],
    machines: AttentionSources["machines"],
): (backendId: string) => string | null {
    const isOne = new Set(rows.map((row) => row.backendId)).size < 2;
    return (id) => (isOne ? null : (machines.find((m) => m.id === id)?.displayName ?? id));
}

/** Every agent session of the live machines, in no order. */
export function openChats({
    projects,
    tasks,
    masterTabs,
    primaryId,
    liveIds,
    sessionStatus,
    pending,
    outcomes,
    unsentSince,
}: Omit<AttentionSources, "machines">): OpenChat[] {
    const chats: OpenChat[] = [];

    function add(
        session: Pick<SessionRef, "id" | "mode" | "state" | "label"> & {
            type: Tab["type"];
            createdAt?: string;
        },
        workspace: Pick<OpenChat, "backendId" | "owner" | "project" | "task">,
    ) {
        const { id, type, label } = session;
        if (!isAgentType(type)) return;
        const requests = pending[id];
        const attention = attentionOf(session, {
            status: sessionStatus[id],
            pendingCount: requests?.count ?? 0,
            pendingKind: requests?.kind ?? null,
            pendingSince: requests?.since ?? null,
            pendingApproval: requests?.approval ?? null,
            outcome: outcomes[id],
            unsentSince: unsentSince[makeSdkSessionKey(workspace.backendId, id)] ?? null,
        });
        chats.push({
            ...workspace,
            session,
            sessionId: id,
            type,
            label: normalizeSessionLabel(type, label),
            createdAt: session.createdAt ?? null,
            attention,
        });
    }

    for (const project of projects) {
        const { backendId, id } = project;
        if (!liveIds.includes(backendId)) continue;
        for (const session of project.sessions) {
            add(session, { backendId, owner: { projectId: id }, project, task: null });
        }
    }
    for (const task of tasks) {
        const { backendId } = task;
        if (!liveIds.includes(backendId) || task.status === "archived") continue;
        const project = projects.find((p) => p.backendId === backendId && p.id === task.projectId);
        // It can't be opened before its project is loaded.
        if (!project) continue;
        for (const session of task.sessions) {
            add(session, { backendId, owner: { taskId: task.id }, project, task });
        }
    }
    if (primaryId && liveIds.includes(primaryId)) {
        for (const tab of masterTabs) {
            const { sessionId, sessionMode, sessionState, type, label, createdAt } = tab;
            if (!sessionId) continue;
            add(
                { id: sessionId, mode: sessionMode, state: sessionState, type, label, createdAt },
                { backendId: primaryId, owner: { master: true }, project: null, task: null },
            );
        }
    }

    return chats;
}

/** The SDK chats of live machines that wait on the owner, in the order they are shown. */
export function buildAttentionRows(sources: AttentionSources): AttentionRow[] {
    const rows: AttentionRow[] = [];
    for (const chat of openChats(sources)) {
        const { backendId, owner, sessionId, type, label, attention, project, task } = chat;
        if (!attention) continue;
        const name = project?.name ?? MASTER_PLACE;
        const place = task ? `${name} / ${taskTitle(task)}` : name;
        rows.push({ backendId, owner, sessionId, type, label, place, attention });
    }
    const machineOf = machineNames(rows, sources.machines);
    return sortByAttention(rows).map((row) => {
        const machine = machineOf(row.backendId);
        return machine === null ? row : { ...row, place: `${machine} · ${row.place}` };
    });
}
