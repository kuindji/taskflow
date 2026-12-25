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

interface AttentionSources {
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

/** The SDK chats of live machines that wait on the owner, in the order they are shown. */
export function buildAttentionRows({
    projects,
    tasks,
    masterTabs,
    primaryId,
    liveIds,
    machines,
    sessionStatus,
    pending,
    outcomes,
    unsentSince,
}: AttentionSources): AttentionRow[] {
    const rows: AttentionRow[] = [];

    function add(
        session: Pick<SessionRef, "id" | "mode" | "state" | "label"> & { type: Tab["type"] },
        workspace: Pick<AttentionRow, "backendId" | "owner" | "place">,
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
        if (!attention) return;
        rows.push({
            ...workspace,
            sessionId: id,
            type,
            label: normalizeSessionLabel(type, label),
            attention,
        });
    }

    for (const { backendId, id, name, sessions } of projects) {
        if (!liveIds.includes(backendId)) continue;
        for (const session of sessions) {
            add(session, { backendId, owner: { projectId: id }, place: name });
        }
    }
    for (const task of tasks) {
        const { backendId } = task;
        if (!liveIds.includes(backendId) || task.status === "archived") continue;
        const project = projects.find((p) => p.backendId === backendId && p.id === task.projectId);
        // It can't be opened before its project is loaded.
        if (!project) continue;
        const place = `${project.name} / ${task.title || task.description || "Untitled"}`;
        for (const session of task.sessions) {
            add(session, { backendId, owner: { taskId: task.id }, place });
        }
    }
    if (primaryId && liveIds.includes(primaryId)) {
        for (const { sessionId, sessionMode, sessionState, type, label } of masterTabs) {
            if (!sessionId) continue;
            add(
                { id: sessionId, mode: sessionMode, state: sessionState, type, label },
                { backendId: primaryId, owner: { master: true }, place: "Master Workspace" },
            );
        }
    }

    const sorted = sortByAttention(rows);
    if (new Set(sorted.map((row) => row.backendId)).size < 2) return sorted;
    return sorted.map((row) => {
        const machine = machines.find((m) => m.id === row.backendId)?.displayName ?? row.backendId;
        return { ...row, place: `${machine} · ${row.place}` };
    });
}
