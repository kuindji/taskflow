import {
    chatAge,
    chatStateOf,
    groupOpenChats,
    isAgentType,
    type ChatState,
    type OpenChatGroup,
} from "@taskflow/shared";

import type { PillModel, ProjectSection, WorkspaceModel } from "./sidebar-model";

export interface ChatRow {
    sessionId: string;
    createdAt: string;
    state: ChatState;
    pill: PillModel;
    workspaceId: string;
    /** The Master workspace's title for its own chats. */
    project: string;
    task: string | null;
    branch: string | null;
}

export type ChatRowGroup = OpenChatGroup<ChatRow>;

/** Every open agent session in these workspaces, as a chat or in a terminal, by urgency. */
export function buildChatList(
    sections: readonly ProjectSection[],
    master: WorkspaceModel | null,
): ChatRowGroup[] {
    const rows: ChatRow[] = [];
    const add = (workspace: WorkspaceModel, project: string, task: string | null) => {
        for (const pill of workspace.pills) {
            if (!isAgentType(pill.type)) continue;
            const status = pill.status === "idle" ? undefined : pill.status;
            rows.push({
                sessionId: pill.sessionId,
                createdAt: pill.createdAt,
                state: chatStateOf(pill, status, pill.attention),
                pill,
                workspaceId: workspace.id,
                project,
                task,
                branch: workspace.branch,
            });
        }
    };
    if (master) add(master, master.title, null);
    for (const { name, workspace, tasks } of sections) {
        add(workspace, name, null);
        for (const task of tasks) add(task, name, task.title);
    }
    return groupOpenChats(rows);
}

/** The state in words, with what an approval is about: a request can have nothing but a title. */
export function chatStateText({ state, pill }: ChatRow): string {
    const approval = pill.attention?.approval;
    return approval ? `${state.text} · ${approval.title}` : state.text;
}

/** A whole row for VoiceOver. */
export function chatRowLabel(row: ChatRow, now: Date): string {
    const { pill, project, task, branch, createdAt } = row;
    const place = task === null ? project : `${project} / ${task}`;
    const age = chatAge(createdAt, now);
    const parts = [pill.label, chatStateText(row), place];
    if (branch !== null) parts.push(`branch ${branch}`);
    if (age !== null) parts.push(age);
    return parts.join(", ");
}

/** Where New chat opens: the selected workspace, the newest chat's, the first project, or Master. */
export function newChatWorkspace(
    sections: readonly ProjectSection[],
    master: WorkspaceModel | null,
    groups: readonly ChatRowGroup[],
    selectedId: string | null,
): WorkspaceModel | null {
    const workspaces = sections.flatMap((section) => [section.workspace, ...section.tasks]);
    if (master) workspaces.push(master);
    const startable = workspaces.filter((workspace) => workspace.canStart);
    const byId = (id: string | null) => startable.find((workspace) => workspace.id === id);
    const newest = groups
        .flatMap((group) => group.rows)
        .filter((row) => byId(row.workspaceId) && !Number.isNaN(Date.parse(row.createdAt)))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .at(0);
    return byId(selectedId) ?? byId(newest?.workspaceId ?? null) ?? startable[0] ?? null;
}
