import type { SessionOwnerRef } from "@taskflow/shared";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    MASTER_WORKSPACE_KEY,
    workspaceBackendId,
    workspaceOwner,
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
        ui.setActiveProject(null);
        setActiveTask(null);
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
    if (task) {
        setActiveTask(task.id);
        ui.setActiveProject(project.id);
    } else {
        ui.setActiveProject(project.id);
        setActiveTask(null);
    }
    return task ? getTaskWorkspaceKey(task.id) : getProjectWorkspaceKey(project.id);
}

/**
 * Shows a task: an active one's workspace, an archived one in the archive, as the sidebar does.
 * Rejects when the machine has no such task.
 */
export async function openTask(backendId: string, taskId: string): Promise<void> {
    if (openWorkspace(backendId, { taskId })) {
        // The sidebar lists either the archive or the active tasks.
        if (useTaskStore.getState().showArchive) useTaskStore.getState().setShowArchive(false);
        return;
    }
    const find = () =>
        useTaskStore
            .getState()
            .archivedTasks.find((t) => t.backendId === backendId && t.id === taskId);
    if (!find()) await useTaskStore.getState().fetchArchivedTasks(backendId);
    const task = find();
    if (!task) throw new Error("The task was not found.");
    const ui = useUIStore.getState();
    useTaskStore.getState().setShowArchive(true);
    ui.setFocusedPanel("workspace");
    useTaskStore.getState().setActiveTask(task.id);
    ui.setActiveProject(task.projectId);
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

/** Finds the open tab's owner among tasks, projects and the Master workspace. */
export function sessionOwner(backendId: string, sessionId: string): SessionOwnerRef | null {
    const { tabsByWorkspace, closingTabs } = useSessionStore.getState();
    for (const [workspaceKey, tabs] of Object.entries(tabsByWorkspace)) {
        const isHere = tabs.some((tab) => tab.sessionId === sessionId && !closingTabs[tab.id]);
        if (isHere && workspaceBackendId(workspaceKey) === backendId) {
            return workspaceOwner(workspaceKey);
        }
    }
    return null;
}
