import { useCallback, useEffect, useMemo, useRef } from "react";
import { MASTER_OWNER_ID } from "@taskflow/shared";
import { WebSocketProvider } from "@/providers/WebSocketProvider";
import { ConnectionOverlay } from "@/components/ConnectionOverlay";
import { RestartCover } from "@/components/RestartCover";
import { useSettingsStore } from "@/stores/settings-store";
import { usePrimaryBackend } from "@/hooks/usePrimaryBackend";
import { useTheme } from "@/hooks/useTheme";
import { hasSeveralMachines } from "@/lib/machines";
import { useUIStore } from "@/stores/ui-store";
import "@/lib/monaco-theme"; // Ensure module-level defineTheme runs
import { AppShell } from "@/components/AppShell";
import { ResizeHandle } from "@/components/ResizeHandle";
import { AgentOperationsHelpDialog } from "@/components/AgentOperationsHelpDialog";
import { BroadcastDialog } from "@/components/BroadcastDialog";
import { CrashReportDialog } from "@/components/CrashReportDialog";
import { DialogHost } from "@/components/DialogHost";
import { KeyboardShortcutsDialog } from "@/components/KeyboardShortcutsDialog";
import { CommandPaletteDialog } from "@/components/CommandPaletteDialog";
import { SettingsModal } from "@/components/settings/SettingsModal";
import { FlowManagementDialog } from "@/components/flows/FlowManagementDialog";
import { ScheduleManagementDialog } from "@/components/schedules/ScheduleManagementDialog";
import { AppearanceDialog } from "@/components/appearance/AppearanceDialog";
import { TaskCreationDialogHost } from "@/components/sidebar/TaskCreationDialogHost";
import { RestartDialog } from "@/components/sidebar/RestartDialog";
import { TaskSidebar } from "@/components/sidebar/TaskSidebar";
import { FileExplorer } from "@/components/panels/FileExplorer";
import { SearchPanel } from "@/components/panels/SearchPanel";
import { WikiPanel } from "@/components/panels/WikiPanel";
import { ChatsPanel } from "@/components/panels/ChatsPanel";
import { BranchesPanel } from "@/components/panels/BranchesPanel";
import { TaskInfoPanel } from "@/components/panels/TaskInfoPanel";
import { FlowPanel } from "@/components/flows/FlowPanel";
import { Workspace } from "@/components/workspace/Workspace";
import { useBackendStore } from "@/stores/backend-store";
import { useTaskStore } from "@/stores/task-store";
import { useFlowStore } from "@/stores/flow-store";
import { TooltipProvider } from "@/components/ui/tooltip";

const FLOW_PANEL_MIN = 150;
const FLOW_PANEL_MAX = 400;

function FlowPanelSlot() {
    const masterWorkspaceActive = useUIStore((s) => s.masterWorkspaceActive);
    const activeTaskId = useTaskStore((s) => s.activeTaskId);
    const activeProjectId = useUIStore((s) => s.activeProjectId);
    const activeOwnerId = masterWorkspaceActive
        ? MASTER_OWNER_ID
        : (activeTaskId ?? activeProjectId);
    const activeFlowId = useFlowStore((s) =>
        activeOwnerId ? s.activeRuns[activeOwnerId]?.flowId : undefined,
    );
    const activeFlowBackendId = useFlowStore((s) =>
        activeOwnerId ? s.activeRuns[activeOwnerId]?.backendId : undefined,
    );
    const flowPanelOpen = useUIStore((s) => s.flowPanelOpen);
    const flowPanelWidth = useUIStore((s) => s.flowPanelWidth);
    const panelGap = useUIStore((s) => s.panelGap);
    const setFlowPanelWidth = useUIStore((s) => s.setFlowPanelWidth);
    const updateSettings = useSettingsStore((s) => s.updateSettings);
    const innerPanelGap = Math.max(panelGap - 3, 0);

    // Auto-open flow panel when a flow run appears
    const prevFlowRunId = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (activeFlowId && activeFlowId !== prevFlowRunId.current) {
            useUIStore.getState().setFlowPanelOpen(true);
        }
        prevFlowRunId.current = activeFlowId;
    }, [activeFlowId]);

    const handleFlowPanelResize = useCallback(
        (delta: number) => {
            const current = useUIStore.getState().flowPanelWidth;
            setFlowPanelWidth(Math.min(FLOW_PANEL_MAX, Math.max(FLOW_PANEL_MIN, current + delta)));
        },
        [setFlowPanelWidth],
    );

    const handleResizeEnd = useCallback(() => {
        const { sidebarWidth, fileExplorerWidth, taskInfoWidth, flowPanelWidth } =
            useUIStore.getState();
        void updateSettings({
            layout: {
                panels: { sidebarWidth, fileExplorerWidth, taskInfoWidth, flowPanelWidth },
            },
        });
    }, [updateSettings]);

    const handleClose = useCallback(() => {
        useUIStore.getState().setFlowPanelOpen(false);
    }, []);

    if (!flowPanelOpen || !activeFlowId || !activeFlowBackendId || !activeOwnerId) {
        return null;
    }

    return (
        <>
            <div
                className="bg-card border-border/50 flex shrink-0 flex-col overflow-hidden rounded-(--window-radius) border shadow-lg shadow-black/20"
                style={{ width: flowPanelWidth }}>
                <FlowPanel
                    ownerId={activeOwnerId}
                    backendId={activeFlowBackendId}
                    onClose={handleClose}
                />
            </div>
            <ResizeHandle
                onResize={handleFlowPanelResize}
                onResizeEnd={handleResizeEnd}
                panelGap={innerPanelGap}
            />
        </>
    );
}

export function App() {
    useTheme();
    const general = useSettingsStore((s) => s.settings?.general);
    const fileExplorerOpen = useUIStore((s) => s.fileExplorerOpen);
    const taskInfoOpen = useUIStore((s) => s.taskInfoOpen);
    const rootStyle = useMemo(
        () =>
            general
                ? {
                      fontFamily: general.fontFamily,
                      fontSize: general.fontSize,
                  }
                : undefined,
        [general],
    );

    useEffect(() => {
        const cleanup = window.taskflow?.onToggleFileExplorer(() => {
            useUIStore.getState().toggleFileExplorer();
        });
        return cleanup;
    }, []);

    useEffect(() => {
        window.taskflow?.sendFileExplorerState(fileExplorerOpen);
    }, [fileExplorerOpen]);

    useEffect(() => {
        const cleanup = window.taskflow?.onToggleTaskInfo(() => {
            useUIStore.getState().toggleTaskInfo();
        });
        return cleanup;
    }, []);

    useEffect(() => {
        window.taskflow?.sendTaskInfoState(taskInfoOpen);
    }, [taskInfoOpen]);

    const primaryId = usePrimaryBackend();
    const severalMachines = useBackendStore((s) => hasSeveralMachines(s.machines));
    const canBroadcast = primaryId !== null && !severalMachines;
    useEffect(() => {
        window.taskflow?.sendBroadcastState(canBroadcast);
    }, [canBroadcast]);

    const shellKey = useBackendStore((s) => s.shellKey);

    const wordWrap = useSettingsStore((s) => s.settings?.editor?.wordWrap);
    const updateSettings = useSettingsStore((s) => s.updateSettings);

    useEffect(() => {
        const cleanup = window.taskflow?.onToggleWordWrap(() => {
            const current = useSettingsStore.getState().settings?.editor?.wordWrap ?? true;
            void updateSettings({ editor: { wordWrap: !current } });
        });
        return cleanup;
    }, [updateSettings]);

    useEffect(() => {
        if (wordWrap != null) {
            window.taskflow?.sendWordWrapState(wordWrap);
        }
    }, [wordWrap]);

    // Prevent Electron/browser default file-drop navigation globally.
    // Individual components (e.g. TerminalPane) opt-in to handle drops.
    useEffect(() => {
        function prevent(e: DragEvent) {
            e.preventDefault();
        }
        document.addEventListener("dragover", prevent);
        document.addEventListener("drop", prevent);
        return () => {
            document.removeEventListener("dragover", prevent);
            document.removeEventListener("drop", prevent);
        };
    }, []);

    return (
        <WebSocketProvider>
            <div style={rootStyle} className="contents">
                <ConnectionOverlay />
                <RestartCover />
                <DialogHost />
                <AgentOperationsHelpDialog />
                <KeyboardShortcutsDialog />
                <CommandPaletteDialog />
                <SettingsModal />
                <FlowManagementDialog />
                <ScheduleManagementDialog />
                <BroadcastDialog />
                <AppearanceDialog />
                <TaskCreationDialogHost />
                <RestartDialog />
                <CrashReportDialog />
                <TooltipProvider>
                    <AppShell
                        key={shellKey}
                        sidebar={<TaskSidebar />}
                        fileExplorer={<FileExplorer />}
                        searchPanel={<SearchPanel />}
                        wikiPanel={<WikiPanel />}
                        chatsPanel={<ChatsPanel />}
                        flowPanel={<FlowPanelSlot />}
                        workspace={<Workspace />}
                        taskInfo={<TaskInfoPanel />}
                        branchesPanel={<BranchesPanel />}
                    />
                </TooltipProvider>
            </div>
        </WebSocketProvider>
    );
}
