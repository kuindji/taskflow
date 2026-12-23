import type { SessionOwnerRef } from "@taskflow/shared";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    MASTER_WORKSPACE_KEY,
} from "@/hooks/useActiveWorkspace";
import { getPrimary } from "@/lib/connection-registry";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";

/** Shows the Master workspace, a project's or a task's; null when `backendId` doesn't hold it. */
function openWorkspace(backendId: string, owner: SessionOwnerRef): string | null {
    const ui = useUIStore.getState();
    const { tasks, setActiveTask } = useTaskStore.getState();
    if (owner.master) {
        // Only the primary machine's Master workspace is shown.
        if (backendId !== getPrimary()) return null;
        ui.setFocusedPanel("workspace");
        setActiveTask(null);
        ui.setActiveProject(null);
        ui.setMasterWorkspaceActive(true);
        return MASTER_WORKSPACE_KEY;
    }
    const task = owner.taskId
        ? tasks.find((t) => t.backendId === backendId && t.id === owner.taskId)
        : undefined;
    if (owner.taskId && !task) return null;
    const projectId = task?.projectId ?? owner.projectId;
    const project = useProjectStore
        .getState()
        .projects.find((p) => p.backendId === backendId && p.id === projectId);
    if (!project) return null;
    ui.setFocusedPanel("workspace");
    ui.setActiveProject(project.id);
    setActiveTask(task?.id ?? null);
    return task ? getTaskWorkspaceKey(task.id) : getProjectWorkspaceKey(project.id);
}

/** Activates the first tab that matches, in whichever split pane holds it. */
export function activateTab(
    workspaceKey: string,
    matches: (tab: Tab) => boolean,
): { paneKey: string; tab: Tab } | null {
    const { tabsByWorkspace, setActiveTab } = useSessionStore.getState();
    for (const pane of ["left", "right"] as const) {
        const paneKey = pane === "right" ? `${workspaceKey}:right` : workspaceKey;
        const tab = tabsByWorkspace[paneKey]?.find(matches);
        if (!tab) continue;
        setActiveTab(paneKey, tab.id);
        useUIStore.getState().setActivePane(workspaceKey, pane);
        return { paneKey, tab };
    }
    return null;
}

/**
 * Shows a session's workspace and its tab. False when that machine's workspace can't be shown,
 * and nothing changes then.
 */
export function openSession(
    backendId: string,
    owner: SessionOwnerRef,
    sessionId: string | undefined,
): boolean {
    const workspaceKey = openWorkspace(backendId, owner);
    if (!workspaceKey) return false;
    if (sessionId) activateTab(workspaceKey, (tab) => tab.sessionId === sessionId);
    return true;
}
