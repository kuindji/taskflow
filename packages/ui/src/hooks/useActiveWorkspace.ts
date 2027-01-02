import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useProjectStore } from "@/stores/project-store";
import { selectedArchivedTask, useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { MSG } from "@taskflow/shared";
import type { SessionOwnerRef, SystemInfoResponse, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { getPrimary, onPrimaryChange, sendRequest } from "@/lib/connection-registry";
import { createPerBackendCache } from "@/lib/per-backend-cache";

export function getTaskWorkspaceKey(taskId: string): string {
    return `task:${taskId}`;
}

export function getProjectWorkspaceKey(projectId: string): string {
    return `project:${projectId}`;
}

export const MASTER_WORKSPACE_KEY = "master";

/** The owner a workspace (or pane) key belongs to; `{}` for an unknown key. */
export function workspaceOwner(workspaceKey: string): SessionOwnerRef {
    const key = workspaceKey.endsWith(":right")
        ? workspaceKey.slice(0, -":right".length)
        : workspaceKey;
    if (key === MASTER_WORKSPACE_KEY) return { master: true };
    if (key.startsWith("task:")) return { taskId: key.slice("task:".length) };
    if (key.startsWith("project:")) return { projectId: key.slice("project:".length) };
    return {};
}

/**
 * The machine a workspace (or pane) key's record lives on; master is
 * primary's. For code that holds a key rather than a record.
 */
export function workspaceBackendId(workspaceKey: string): string | null {
    const { taskId, projectId, master } = workspaceOwner(workspaceKey);
    if (master) return getPrimary();
    if (taskId) {
        return useTaskStore.getState().tasks.find((t) => t.id === taskId)?.backendId ?? null;
    }
    if (projectId) {
        return (
            useProjectStore.getState().projects.find((p) => p.id === projectId)?.backendId ?? null
        );
    }
    return null;
}

const homedirCache = createPerBackendCache(
    (backendId) =>
        sendRequest<SystemInfoResponse>(backendId, MSG.SYSTEM_INFO, {}).then((res) => res.homedir),
    "homedir-cache",
);

/** Fetch a machine's home directory ahead of the master workspace needing it. */
export function prefetchHomedir(backendId: string): void {
    homedirCache.get(backendId).catch(() => {});
}

function useHomedir(backendId: string | null): string | null {
    const [homedir, setHomedir] = useState<string | null>(() =>
        backendId ? homedirCache.peek(backendId) : null,
    );

    useEffect(() => {
        if (!backendId) {
            setHomedir(null);
            return;
        }
        let cancelled = false;
        setHomedir(homedirCache.peek(backendId));
        homedirCache.get(backendId).then(
            (next) => {
                if (!cancelled) setHomedir(next);
            },
            () => {},
        );
        return () => {
            cancelled = true;
        };
    }, [backendId]);

    return homedir;
}

/** The archived task selected in the sidebar, or null. */
export function useActiveArchivedTask(): Scoped<Task> | null {
    const masterWorkspaceActive = useUIStore((s) => s.masterWorkspaceActive);
    const task = useTaskStore(selectedArchivedTask);
    return masterWorkspaceActive ? null : task;
}

export function useActiveWorkspace() {
    const activeTaskId = useTaskStore((s) => s.activeTaskId);
    const activeProjectId = useUIStore((s) => s.activeProjectId);
    const masterWorkspaceActive = useUIStore((s) => s.masterWorkspaceActive);
    const archivedSelected = useTaskStore((s) => selectedArchivedTask(s) !== null);
    const activeTask = useTaskStore((s) =>
        activeTaskId ? (s.tasks.find((entry) => entry.id === activeTaskId) ?? null) : null,
    );
    const targetProjectId = activeTask ? activeTask.projectId : activeProjectId;
    const activeProject = useProjectStore((s) =>
        targetProjectId ? (s.projects.find((entry) => entry.id === targetProjectId) ?? null) : null,
    );
    // The master workspace is primary's, so its working directory is primary's home.
    const primaryId = useSyncExternalStore(onPrimaryChange, getPrimary);
    const homedir = useHomedir(masterWorkspaceActive ? primaryId : null);

    return useMemo(() => {
        if (masterWorkspaceActive) {
            return {
                scope: "master" as const,
                task: null,
                project: null,
                workingDir: homedir ?? null,
                workspaceKey: MASTER_WORKSPACE_KEY,
            };
        }

        const empty = {
            scope: null,
            task: null,
            project: null,
            workingDir: null,
            workspaceKey: null,
        };

        // An archived task has no workspace, not even its project's.
        if (archivedSelected) return empty;

        if (activeTask && activeProject) {
            const workingDir =
                activeTask.worktree.enabled && activeTask.worktree.path
                    ? activeTask.worktree.path
                    : activeProject.path;
            return {
                scope: "task" as const,
                task: activeTask,
                project: activeProject,
                workingDir,
                workspaceKey: getTaskWorkspaceKey(activeTask.id),
            };
        }

        if (activeProject) {
            return {
                scope: "project" as const,
                task: null,
                project: activeProject,
                workingDir: activeProject.path,
                workspaceKey: getProjectWorkspaceKey(activeProject.id),
            };
        }

        return empty;
    }, [activeProject, activeTask, archivedSelected, homedir, masterWorkspaceActive]);
}
