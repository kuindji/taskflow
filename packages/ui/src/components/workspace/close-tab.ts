import { useSessionStore, isSessionExited } from "@/stores/session-store";
import type { Tab } from "@/stores/session-store";
import { destroyTerminal } from "@/components/panes/TerminalPane";
import { terminalCache } from "@/components/panes/terminal/terminal-lifecycle";
import {
    isEditorDirty,
    clearEditorDirty,
    clearDiskState,
    clearViewState,
    disposeUnusedEditorModel,
} from "@/components/panes/editor-dirty-state";
import { workspaceBackendId } from "@/hooks/useActiveWorkspace";
import { alert, confirm } from "@/stores/dialog-store";

function hasOtherOpenFileTab(
    backendId: string,
    filePath: string,
    closingWorkspaceKey: string,
    closingTabId: string,
): boolean {
    const { tabsByWorkspace } = useSessionStore.getState();
    for (const [wsKey, tabs] of Object.entries(tabsByWorkspace)) {
        if (workspaceBackendId(wsKey) !== backendId) continue;
        for (const candidate of tabs) {
            if (wsKey === closingWorkspaceKey && candidate.id === closingTabId) continue;
            if (
                (candidate.type === "editor" || candidate.type === "markdown") &&
                candidate.filePath === filePath
            ) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Close a workspace tab the way its close button does: an editor or markdown
 * tab with unsaved edits, or a CLI editor that is still running, asks first.
 * The tab button, Close Tab menu item and Cmd/Ctrl+W all come through here.
 */
function requestCloseTab(workspaceKey: string, tab: Tab): void {
    const backendId = workspaceBackendId(workspaceKey);
    const isFileTab =
        (tab.type === "editor" || tab.type === "markdown") &&
        Boolean(tab.filePath) &&
        backendId !== null;
    const isLastTabForFile =
        isFileTab &&
        tab.filePath !== undefined &&
        backendId !== null &&
        !hasOtherOpenFileTab(backendId, tab.filePath, workspaceKey, tab.id);

    const doClose = () => {
        const terminal = tab.sessionId ? terminalCache.get(tab.sessionId) : undefined;
        // A close the session's machine refuses keeps the tab, so the terminal
        // and editor buffer state go only once the close went through.
        void useSessionStore
            .getState()
            .closeTab(workspaceKey, tab.id)
            .then(
                () => {
                    if (
                        isFileTab &&
                        tab.filePath &&
                        backendId !== null &&
                        !hasOtherOpenFileTab(backendId, tab.filePath, workspaceKey, tab.id)
                    ) {
                        clearEditorDirty(backendId, tab.filePath);
                        clearDiskState(backendId, tab.filePath);
                        clearViewState(backendId, tab.filePath);
                        disposeUnusedEditorModel(backendId, tab.filePath);
                    }
                    if (!tab.sessionId || tab.sessionMode === "sdk") return;
                    // Another one belongs to the chat restored by another client meanwhile.
                    if (terminalCache.get(tab.sessionId) === terminal)
                        destroyTerminal(tab.sessionId);
                },
                (error: unknown) =>
                    alert({
                        title: `"${tab.label}" couldn't be closed`,
                        description: error instanceof Error ? error.message : String(error),
                    }),
            );
    };

    if (
        isLastTabForFile &&
        tab.filePath &&
        backendId !== null &&
        isEditorDirty(backendId, tab.filePath)
    ) {
        void confirm({
            title: "Unsaved Changes",
            description: `"${tab.filePath.split("/").pop()}" has unsaved changes that will be lost.`,
            confirmLabel: "Close Without Saving",
            cancelLabel: "Cancel",
            variant: "destructive",
            onConfirm: async () => doClose(),
        });
        return;
    }

    if (tab.type === "editor" && tab.sessionId && !isSessionExited(tab.sessionId)) {
        void confirm({
            title: "Editor Still Running",
            description: `"${tab.label}" is still running. Unsaved changes will be lost.`,
            confirmLabel: "Close Editor",
            cancelLabel: "Cancel",
            variant: "destructive",
            onConfirm: async () => doClose(),
        });
        return;
    }

    doClose();
}

export { requestCloseTab };
