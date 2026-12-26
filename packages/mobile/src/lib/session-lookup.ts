import type { MobileSessionOwner, MobileStoreState } from "@taskflow/mobile-core";
import { MASTER_WORKSPACE_TITLE, type SessionRef, type Task } from "@taskflow/shared";

import { MASTER_WORKSPACE_ID } from "./sidebar-model";

/** The lists that hold every session this app knows. */
export type SessionLists = Pick<MobileStoreState, "projects" | "tasks" | "masterSessions">;

export interface SessionContext {
    ref: SessionRef;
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
            workspaceId: MASTER_WORKSPACE_ID,
            workspaceTitle: MASTER_WORKSPACE_TITLE,
            owner: { master: true },
        };
    }
    return null;
}

/** Where a session works: its project and the branch checked out there. */
export interface SessionPlace {
    name: string;
    branch: string | null;
}

/** The session's project and branch; the master workspace has only its name. */
export function sessionPlace(
    { projects, tasks, changeStats }: Pick<MobileStoreState, "projects" | "tasks" | "changeStats">,
    { projectId, workspaceId, workspaceTitle }: SessionContext,
): SessionPlace {
    if (projectId === undefined) return { name: workspaceTitle, branch: null };
    const name = projects.find((project) => project.id === projectId)?.name ?? workspaceTitle;
    const worktree = tasks.find((task) => task.id === workspaceId)?.worktree;
    // A task without its own worktree works in the project's checkout.
    const branch = worktree?.enabled
        ? worktree.branch || null
        : changeStats[projectId]?.branch || null;
    return { name, branch };
}

/** Whether a loaded chat notifies even with "Show notifications" off. */
export function hasChatSetToNotify({ projects, tasks, masterSessions }: SessionLists): boolean {
    const lists = [...projects, ...tasks].map((owner) => owner.sessions);
    return [...lists, masterSessions ?? []].some((sessions) =>
        sessions.some((session) => session.notifications === "on"),
    );
}
