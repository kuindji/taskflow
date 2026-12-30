import {
    chatBranch,
    chatStateOf,
    groupOpenChats,
    type ChatState,
    type OpenChatGroup,
    type Task,
} from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import {
    machineNames,
    MASTER_PLACE,
    openChats,
    taskTitle,
    type AttentionSources,
    type OpenChat,
} from "./attention-rows";

export interface ChatRow extends Pick<
    OpenChat,
    "backendId" | "owner" | "sessionId" | "type" | "label" | "attention"
> {
    /** Empty for a tab that doesn't know it yet. */
    createdAt: string;
    state: ChatState;
    /** Only when the rows span machines. */
    machine: string | null;
    project: string;
    task: string | null;
    branch: string | null;
}

export type ChatRowGroup = OpenChatGroup<ChatRow>;

interface ChatSources extends AttentionSources {
    /** Each repository's current branch by its project's or worktree task's id. */
    branchByTarget: Record<string, string | null>;
}

/** The branch a workspace's files are on; a subtask's are in its parent's worktree. */
export function workspaceBranch(
    projectId: string,
    task: Scoped<Task> | null,
    tasks: readonly Scoped<Task>[],
    branchByTarget: Record<string, string | null>,
): string | null {
    const root = task?.parentId
        ? (tasks.find((t) => t.backendId === task.backendId && t.id === task.parentId) ?? task)
        : task;
    return chatBranch(
        root?.worktree ?? null,
        // By the parent's id also when the parent isn't loaded.
        task ? branchByTarget[task.parentId ?? task.id] : undefined,
        branchByTarget[projectId],
    );
}

/** Every open agent session of the live machines, as a chat or in a terminal, by urgency. */
export function buildChatRows(sources: ChatSources): ChatRowGroup[] {
    const { tasks, machines, sessionStatus, branchByTarget } = sources;
    const chats = openChats(sources);
    const machineOf = machineNames(chats, machines);
    return groupOpenChats(
        chats.map(({ session, createdAt, project, task, ...chat }): ChatRow => ({
            ...chat,
            createdAt: createdAt ?? "",
            state: chatStateOf(session, sessionStatus[chat.sessionId], chat.attention),
            machine: machineOf(chat.backendId),
            project: project?.name ?? MASTER_PLACE,
            task: task && taskTitle(task),
            branch: project && workspaceBranch(project.id, task, tasks, branchByTarget),
        })),
    );
}
