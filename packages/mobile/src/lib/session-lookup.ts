import type { MobileSessionOwner, MobileStoreState } from "@taskflow/mobile-core";
import { MASTER_WORKSPACE_TITLE, type Project, type SessionRef, type Task } from "@taskflow/shared";

import { MASTER_WORKSPACE_ID } from "./sidebar-model";

/** The lists that hold every session this app knows. */
export type SessionLists = Pick<MobileStoreState, "projects" | "tasks" | "masterSessions">;

export interface SessionContext {
    ref: SessionRef;
    /** The same base as the backend uses for relative media paths. */
    cwd?: string;
    workspaceId: string;
    workspaceTitle: string;
    projectId?: string;
    owner: MobileSessionOwner;
}

/** A task's workspace title, as the sidebar shows it. */
export function taskWorkspaceTitle(task: Task): string {
    return task.title.trim() || task.description.trim() || "Untitled";
}

/** Finds a session among active tasks, projects and the master workspace, with its workspace. */
export function findSessionContext(
    { projects, tasks, masterSessions }: SessionLists,
    sessionId: string,
): SessionContext | null {
    for (const task of tasks) {
        const ref = task.sessions.find((session) => session.id === sessionId);
        if (ref) {
            return {
                ref,
                cwd:
                    ref.cwd ??
                    (task.worktree?.enabled && task.worktree.path
                        ? task.worktree.path
                        : projects.find((p) => p.id === task.projectId)?.path),
                workspaceId: task.id,
                workspaceTitle: taskWorkspaceTitle(task),
                projectId: task.projectId,
                owner: { taskId: task.id },
            };
        }
    }
    for (const project of projects) {
        const ref = project.sessions.find((session) => session.id === sessionId);
        if (ref) {
            return {
                ref,
                cwd: ref.cwd ?? project.path,
                workspaceId: `project:${project.id}`,
                workspaceTitle: project.name,
                projectId: project.id,
                owner: { projectId: project.id },
            };
        }
    }
    const ref = masterSessions?.find((session) => session.id === sessionId);
    if (ref) {
        return {
            ref,
            cwd: ref.cwd,
            workspaceId: MASTER_WORKSPACE_ID,
            workspaceTitle: MASTER_WORKSPACE_TITLE,
            owner: { master: true },
        };
    }
    return null;
}

/** Where a session belongs: its project, and its task if it has one. */
export interface SessionPlace {
    name: string;
    task: string | null;
}

/** The session's project and task. Outside a project there is only the workspace's name. */
export function sessionPlace(
    projects: readonly Project[],
    { projectId, workspaceTitle, owner }: SessionContext,
): SessionPlace {
    const project = projects.find(({ id }) => id === projectId);
    if (!project) return { name: workspaceTitle, task: null };
    return { name: project.name, task: "taskId" in owner ? workspaceTitle : null };
}

/** Whether a loaded chat notifies even with "Show notifications" off. */
export function hasChatSetToNotify({ projects, tasks, masterSessions }: SessionLists): boolean {
    const lists = [...projects, ...tasks].map((owner) => owner.sessions);
    return [...lists, masterSessions ?? []].some((sessions) =>
        sessions.some((session) => session.notifications === "on"),
    );
}
