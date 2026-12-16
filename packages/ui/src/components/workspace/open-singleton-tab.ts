import { useSessionStore } from "@/stores/session-store";
import { focusedPaneKey } from "@/stores/ui-store";

/**
 * Activates a workspace's Changes or History tab in whichever split pane holds
 * it, or opens one in the focused pane. `workspaceKey` is the base key.
 */
function openSingletonTab(workspaceKey: string, type: "changes" | "history", label: string): void {
    const store = useSessionStore.getState();
    const rightKey = `${workspaceKey}:right`;
    const allTabs = [
        ...(store.tabsByWorkspace[workspaceKey] ?? []),
        ...(store.tabsByWorkspace[rightKey] ?? []),
    ];
    const existingTab = allTabs.find((tab) => tab.type === type);
    if (existingTab) {
        const rightTabs = store.tabsByWorkspace[rightKey] ?? [];
        if (rightTabs.some((t) => t.id === existingTab.id)) {
            store.setActiveTab(rightKey, existingTab.id);
        } else {
            store.setActiveTab(workspaceKey, existingTab.id);
        }
        return;
    }
    store.addTab(focusedPaneKey(workspaceKey), {
        id: crypto.randomUUID(),
        type,
        label,
    });
}

export { openSingletonTab };
