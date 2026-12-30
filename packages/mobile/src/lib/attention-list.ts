import {
    attentionReasonText,
    shortElapsed,
    sortByAttention,
    type Attention,
} from "@taskflow/shared";

import type { ConnectionState } from "./connection-controller";
import type { PillModel, ProjectSection, WorkspaceModel } from "./sidebar-model";

export interface AttentionRow {
    sessionId: string;
    pill: PillModel;
    workspaceId: string;
    /** "Project / Task", "Project" or "Master Workspace". */
    place: string;
    attention: Attention;
}

/** The chats in these workspaces that wait on the owner, in the order they are shown. */
export function buildAttentionList(
    sections: readonly ProjectSection[],
    master: WorkspaceModel | null,
): AttentionRow[] {
    const rows: AttentionRow[] = [];
    const add = (workspace: WorkspaceModel, place: string) => {
        for (const pill of workspace.pills) {
            const { sessionId, attention } = pill;
            if (!attention) continue;
            rows.push({ sessionId, pill, workspaceId: workspace.id, place, attention });
        }
    };
    if (master) add(master, master.title);
    for (const { name, workspace, tasks } of sections) {
        add(workspace, name);
        for (const task of tasks) add(task, `${name} / ${task.title}`);
    }
    return sortByAttention(rows);
}

/**
 * What the empty list says; null when a failed load is already reported above it. `ready`:
 * requests can be sent. `loaded`: this machine's data has arrived once. `empty`: what a loaded one says.
 */
export function attentionPlaceholder(
    kind: ConnectionState["kind"],
    ready: boolean,
    loaded: boolean,
    failed: boolean,
    empty: string,
): string | null {
    if (kind !== "connecting" && kind !== "connected") return "Can't reach this machine.";
    if (kind === "connected" && !ready) return "Reconnecting…";
    if (failed) return null;
    return loaded ? empty : "Connecting…";
}

/** A whole row for VoiceOver. */
export function attentionRowLabel({ pill, place, attention }: AttentionRow, now: Date): string {
    const { reason, since, approval } = attention;
    const parts = [pill.label, attentionReasonText(reason)];
    if (approval) parts.push(approval.title);
    parts.push(place);
    if (since !== null) parts.push(shortElapsed(since, now));
    return parts.join(", ");
}
