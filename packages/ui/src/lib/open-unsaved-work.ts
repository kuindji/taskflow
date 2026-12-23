import {
    getProjectWorkspaceKey,
    MASTER_WORKSPACE_KEY,
    workspaceBackendId,
    workspaceOwner,
} from "@/hooks/useActiveWorkspace";
import { openFileInApp } from "@/lib/open-file";
import { activateTab, openSession } from "@/lib/open-session";
import { useMarkdownInputStore } from "@/stores/markdown-input-store";
import { useProjectStore } from "@/stores/project-store";
import { baseWorkspaceKey } from "@/stores/session-helpers";
import { findSessionTab, useSessionStore } from "@/stores/session-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { unsavedSource } from "./unsaved-work";

function openChat(sessionId: string): boolean {
    const found = findSessionTab(sessionId);
    if (!found) return false;
    const { workspaceKey } = found;
    const backendId = workspaceBackendId(baseWorkspaceKey(workspaceKey));
    return backendId !== null && openSession(backendId, workspaceOwner(workspaceKey), sessionId);
}

function openFile(backendId: string, filePath: string): boolean {
    const { tabsByWorkspace, setTabMode } = useSessionStore.getState();
    for (const [paneKey, tabs] of Object.entries(tabsByWorkspace)) {
        const workspaceKey = baseWorkspaceKey(paneKey);
        const tab = tabs.find((candidate) => candidate.filePath === filePath);
        if (!tab || tab.sessionId || workspaceBackendId(workspaceKey) !== backendId) continue;
        if (!openSession(backendId, workspaceOwner(workspaceKey), undefined)) continue;
        activateTab(workspaceKey, (candidate) => candidate.id === tab.id);
        if (tab.type === "markdown") setTabMode(paneKey, tab.id, "edit");
        return true;
    }
    // Its tab is gone, for example with its task, but the edits are still there.
    const project = useProjectStore.getState().projects.find((p) => p.backendId === backendId);
    const owner = project ? { projectId: project.id } : { master: true };
    if (!openSession(backendId, owner, undefined)) return false;
    void openFileInApp(
        filePath,
        project ? getProjectWorkspaceKey(project.id) : MASTER_WORKSPACE_KEY,
    );
    return true;
}

/** Shows the place where the unsaved work can be saved or discarded; false when it can't. */
export function openUnsavedWork(id: string): boolean {
    const source = unsavedSource(id);
    switch (source.kind) {
        case "file":
            return openFile(source.backendId, source.filePath);
        case "new-task":
            // It is open, or there would be nothing unsaved in it.
            return useTaskCreationStore.getState().newTaskOpen;
        case "input":
            if (!openChat(source.sessionId)) return false;
            useMarkdownInputStore.getState().open(source.sessionId);
            return true;
        case "draft":
            return openChat(source.sessionId);
    }
}
