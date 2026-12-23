import type { Project, SessionRef, Task } from "@taskflow/shared";

export interface SessionContext {
    ref: SessionRef;
    workspaceId: string;
    workspaceTitle: string;
    projectId?: string;
    owner: { taskId: string } | { projectId: string };
}

/** A task's workspace title, as the sidebar shows it. */
export function taskWorkspaceTitle(task: Task): string {
    return task.title.trim() || task.description.trim() || "Untitled";
}

/** Finds a session among active tasks and project-level sessions, with its workspace. */
export function findSessionContext(
    projects: readonly Project[],
    tasks: readonly Task[],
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
    return null;
}

/** Whether a loaded chat notifies even with "Show notifications" off. */
export function hasChatSetToNotify(projects: readonly Project[], tasks: readonly Task[]): boolean {
    return [...projects, ...tasks].some((owner) =>
        owner.sessions.some((session) => session.notifications === "on"),
    );
}
