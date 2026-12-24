import { useEffect } from "react";
import { isDialogOpen } from "@/lib/global-shortcuts";
import { focusedPaneKey, useUIStore } from "@/stores/ui-store";
import { withoutClosing } from "@/stores/session-helpers";
import { useSessionStore } from "@/stores/session-store";
import { useMarkdownInputStore } from "@/stores/markdown-input-store";

/** Toggle the Markdown Input editor of the focused pane's active session. */
function toggleMarkdownInput(workspaceKey: string): void {
    const activeTab = useSessionStore.getState().getActiveTab(focusedPaneKey(workspaceKey));
    if (activeTab?.sessionId) {
        useMarkdownInputStore.getState().toggle(activeTab.sessionId);
    }
}

interface KeyboardShortcutHandlers {
    handleCloseActiveTab: () => void;
    handleReopenClosedChat: () => void;
    handleOpenNewTask: () => void;
    handleOpenDefaultTerminal: () => Promise<void>;
    handleOpenDefaultAgent: () => Promise<void>;
    isElectron: boolean;
    workspaceKey: string | null;
}

function useWorkspaceKeyboardShortcuts({
    handleCloseActiveTab,
    handleReopenClosedChat,
    handleOpenNewTask,
    handleOpenDefaultTerminal,
    handleOpenDefaultAgent,
    isElectron,
    workspaceKey,
}: KeyboardShortcutHandlers) {
    const openSettings = useUIStore((s) => s.openSettings);
    const openShortcutsDialog = useUIStore((s) => s.openShortcutsDialog);
    const openAgentOperationsHelp = useUIStore((s) => s.openAgentOperationsHelp);
    const toggleFlowManagement = useUIStore((s) => s.toggleFlowManagement);
    const toggleScheduleManagement = useUIStore((s) => s.toggleScheduleManagement);
    const setBroadcastOpen = useUIStore((s) => s.setBroadcastOpen);
    const toggleAppearance = useUIStore((s) => s.toggleAppearance);
    const toggleFileExplorer = useUIStore((s) => s.toggleFileExplorer);
    const toggleSearchPanel = useUIStore((s) => s.toggleSearchPanel);
    const toggleTaskInfo = useUIStore((s) => s.toggleTaskInfo);

    useEffect(() => {
        const cleanupFns: Array<() => void> = [];
        const onCloseTab = isElectron ? window.taskflow?.onCloseTab : undefined;
        const onReopenClosedChat = isElectron ? window.taskflow?.onReopenClosedChat : undefined;
        const onNewTask = isElectron ? window.taskflow?.onNewTask : undefined;
        const onNewTerminal = isElectron ? window.taskflow?.onNewTerminal : undefined;
        const onOpenSettings = isElectron ? window.taskflow?.onOpenSettings : undefined;
        const onOpenKeyboardShortcuts = isElectron
            ? window.taskflow?.onOpenKeyboardShortcuts
            : undefined;
        const onOpenAgentOperationsHelp = isElectron
            ? window.taskflow?.onOpenAgentOperationsHelp
            : undefined;
        const onOpenAppearance = isElectron ? window.taskflow?.onOpenAppearance : undefined;
        const onOpenFlows = isElectron ? window.taskflow?.onOpenFlows : undefined;
        const onOpenSchedules = isElectron ? window.taskflow?.onOpenSchedules : undefined;
        const onOpenBroadcast = isElectron ? window.taskflow?.onOpenBroadcast : undefined;

        const runIfNoDialogOpen = (action: () => void) => () => {
            if (isDialogOpen()) return;
            action();
        };

        if (onCloseTab) {
            cleanupFns.push(onCloseTab(runIfNoDialogOpen(handleCloseActiveTab)));
        }
        if (onReopenClosedChat) {
            cleanupFns.push(onReopenClosedChat(runIfNoDialogOpen(handleReopenClosedChat)));
        }
        if (onNewTask) {
            cleanupFns.push(onNewTask(runIfNoDialogOpen(handleOpenNewTask)));
        }
        if (onNewTerminal) {
            cleanupFns.push(
                onNewTerminal(runIfNoDialogOpen(() => void handleOpenDefaultTerminal())),
            );
        }

        const onNewAgent = isElectron ? window.taskflow?.onNewAgent : undefined;
        if (onNewAgent) {
            cleanupFns.push(onNewAgent(runIfNoDialogOpen(() => void handleOpenDefaultAgent())));
        }
        if (onOpenSettings) {
            cleanupFns.push(onOpenSettings(runIfNoDialogOpen(openSettings)));
        }
        if (onOpenKeyboardShortcuts) {
            cleanupFns.push(onOpenKeyboardShortcuts(runIfNoDialogOpen(openShortcutsDialog)));
        }
        if (onOpenAgentOperationsHelp) {
            cleanupFns.push(onOpenAgentOperationsHelp(runIfNoDialogOpen(openAgentOperationsHelp)));
        }
        if (onOpenAppearance) {
            cleanupFns.push(onOpenAppearance(runIfNoDialogOpen(toggleAppearance)));
        }
        if (onOpenFlows) {
            cleanupFns.push(onOpenFlows(runIfNoDialogOpen(toggleFlowManagement)));
        }
        if (onOpenSchedules) {
            cleanupFns.push(onOpenSchedules(runIfNoDialogOpen(toggleScheduleManagement)));
        }
        if (onOpenBroadcast) {
            cleanupFns.push(onOpenBroadcast(runIfNoDialogOpen(() => setBroadcastOpen(true))));
        }

        const onToggleMarkdownInput = isElectron
            ? window.taskflow?.onToggleMarkdownInput
            : undefined;

        if (onToggleMarkdownInput) {
            cleanupFns.push(
                onToggleMarkdownInput(
                    runIfNoDialogOpen(() => {
                        if (workspaceKey) toggleMarkdownInput(workspaceKey);
                    }),
                ),
            );
        }

        const onToggleSplit = isElectron ? window.taskflow?.onToggleSplit : undefined;

        if (onToggleSplit) {
            cleanupFns.push(
                onToggleSplit(
                    runIfNoDialogOpen(() => {
                        if (!workspaceKey) return;
                        const uiState = useUIStore.getState();
                        const split = uiState.splitByWorkspace[workspaceKey];
                        if (split) {
                            useSessionStore.getState().mergeSplitTabs(workspaceKey);
                        }
                        uiState.toggleSplit(workspaceKey);
                    }),
                ),
            );
        }

        const needsCloseTabFallback = !onCloseTab;
        const needsReopenClosedChatFallback = !onReopenClosedChat;
        const needsNewTaskFallback = !onNewTask;
        const needsNewTerminalFallback = !onNewTerminal;
        const needsNewAgentFallback = !onNewAgent;
        const needsFileExplorerFallback = !window.taskflow?.onToggleFileExplorer;
        const needsTaskInfoFallback = !window.taskflow?.onToggleTaskInfo;
        const needsSearchPanelFallback = !window.taskflow?.onToggleSearchPanel;
        const needsMarkdownInputFallback = !onToggleMarkdownInput;
        const needsSplitFallback = !onToggleSplit;

        // Capture-phase listener for Cmd+J so it fires before Monaco/xterm
        // can swallow the event.
        const onCaptureKeyDown = (e: KeyboardEvent) => {
            if (!(e.metaKey || e.ctrlKey)) return;
            if (e.key.toLowerCase() !== "j") return;
            if (isDialogOpen()) return;
            e.preventDefault();
            e.stopPropagation();
            void handleOpenDefaultAgent();
        };

        if (needsNewAgentFallback) {
            window.addEventListener("keydown", onCaptureKeyDown, true);
        }

        const onKeyDown = (e: KeyboardEvent) => {
            if (!(e.metaKey || e.ctrlKey)) return;
            if (isDialogOpen()) return;

            if (needsCloseTabFallback && e.key.toLowerCase() === "w") {
                e.preventDefault();
                handleCloseActiveTab();
                return;
            }

            if (needsNewTaskFallback && e.key.toLowerCase() === "n") {
                e.preventDefault();
                handleOpenNewTask();
                return;
            }

            if (needsReopenClosedChatFallback && e.shiftKey && e.code === "KeyT") {
                e.preventDefault();
                handleReopenClosedChat();
                return;
            }

            if (needsNewTerminalFallback && e.key.toLowerCase() === "t") {
                e.preventDefault();
                void handleOpenDefaultTerminal();
                return;
            }

            if (e.shiftKey && needsMarkdownInputFallback && e.code === "KeyE") {
                e.preventDefault();
                if (workspaceKey) toggleMarkdownInput(workspaceKey);
                return;
            }

            if (e.shiftKey && needsSplitFallback && e.code === "KeyS") {
                e.preventDefault();
                if (workspaceKey) {
                    const uiState = useUIStore.getState();
                    const split = uiState.splitByWorkspace[workspaceKey];
                    if (split) {
                        useSessionStore.getState().mergeSplitTabs(workspaceKey);
                    }
                    uiState.toggleSplit(workspaceKey);
                }
                return;
            }

            if (e.shiftKey && needsSearchPanelFallback && e.key.toLowerCase() === "f") {
                e.preventDefault();
                toggleSearchPanel();
                return;
            }

            if (needsFileExplorerFallback && !e.shiftKey && e.key.toLowerCase() === "e") {
                e.preventDefault();
                toggleFileExplorer();
                return;
            }

            if (needsTaskInfoFallback && !e.shiftKey && e.key.toLowerCase() === "i") {
                e.preventDefault();
                toggleTaskInfo();
                return;
            }

            // Cmd+1-9: workspace tab switching (only when workspace is focused
            // and not in panel navigation mode)
            if (!e.shiftKey && !e.altKey) {
                const digit = parseInt(e.key, 10);
                if (digit >= 1 && digit <= 9) {
                    const state = useUIStore.getState();
                    if (
                        state.focusedPanel === "workspace" &&
                        !state.navigationMode &&
                        workspaceKey
                    ) {
                        e.preventDefault();
                        const targetKey = focusedPaneKey(workspaceKey);
                        const { tabsByWorkspace, closingTabs, setActiveTab } =
                            useSessionStore.getState();
                        const tabs = withoutClosing(tabsByWorkspace[targetKey] ?? [], closingTabs);
                        if (digit <= tabs.length) setActiveTab(targetKey, tabs[digit - 1].id);
                    }
                }
            }
        };

        window.addEventListener("keydown", onKeyDown);

        return () => {
            cleanupFns.forEach((cleanup) => cleanup());
            window.removeEventListener("keydown", onCaptureKeyDown, true);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [
        isElectron,
        handleCloseActiveTab,
        handleReopenClosedChat,
        handleOpenDefaultTerminal,
        handleOpenDefaultAgent,
        handleOpenNewTask,
        openSettings,
        openShortcutsDialog,
        openAgentOperationsHelp,
        toggleAppearance,
        toggleFlowManagement,
        toggleScheduleManagement,
        setBroadcastOpen,
        toggleFileExplorer,
        toggleSearchPanel,
        toggleTaskInfo,
        workspaceKey,
    ]);
}

export { useWorkspaceKeyboardShortcuts };
