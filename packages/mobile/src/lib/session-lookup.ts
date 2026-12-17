import type { Project, SessionRef, Task } from "@taskflow/shared";

export interface SessionContext {
    ref: SessionRef;
    workspaceId: string;
    workspaceTitle: string;
    owner: { taskId: string } | { projectId: string };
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
                workspaceTitle: task.title.trim() || task.description.trim() || "Untitled",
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
                owner: { projectId: project.id },
            };
        }
    }
    return null;
}
