import { useCallback } from "react";
import type { ShellListResponse } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { useClosedChatStore } from "@/stores/closed-chat-store";
import { alert } from "@/stores/dialog-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { focusedPaneKey, useUIStore } from "@/stores/ui-store";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { sendRequest } from "@/lib/connection-registry";
import { requestCloseTab } from "../close-tab";
import { getShellSessionLabel, resolveTerminalShellPath } from "@/lib/terminal-shells";
import type { useActiveWorkspace } from "@/hooks/useActiveWorkspace";

type Workspace = ReturnType<typeof useActiveWorkspace>;

interface TabOpsParams {
    workspace: Workspace;
    defaultShellPath: string | null;
    configuredShell: string;
}

interface TabOpsResult {
    handleCloseActiveTab: () => void;
    handleReopenClosedChat: () => void;
    handleOpenNewTask: () => void;
    handleOpenDefaultTerminal: () => Promise<void>;
    handleOpenDefaultAgent: () => Promise<void>;
}

function useWorkspaceTabOps({
    workspace,
    defaultShellPath,
    configuredShell,
}: TabOpsParams): TabOpsResult {
    const createSession = useSessionStore((s) => s.createSession);
    const backendId = useWorkspaceBackend();
    const defaultAgent = useSettingsStore(
        (s) => (backendId ? s.byBackend[backendId] : s.settings)?.general.defaultAgent ?? "claude",
    );
    const setActiveTask = useTaskStore((s) => s.setActiveTask);
    const requestNewTask = useTaskCreationStore((s) => s.requestNewTask);
    const setActiveProject = useUIStore((s) => s.setActiveProject);
    const setFocusedPanel = useUIStore((s) => s.setFocusedPanel);

    const handleCloseActiveTab = useCallback(() => {
        if (!workspace.workspaceKey) {
            if (workspace.scope === "task") setActiveTask(null);
            else if (workspace.scope === "project") setActiveProject(null);
            return;
        }

        const targetKey = focusedPaneKey(workspace.workspaceKey);
        const targetActiveTab = useSessionStore.getState().getActiveTab(targetKey);

        if (targetActiveTab) {
            requestCloseTab(targetKey, targetActiveTab);
        } else if (workspace.scope === "task") {
            setActiveTask(null);
        } else if (workspace.scope === "project") {
            setActiveProject(null);
        }
    }, [workspace.workspaceKey, workspace.scope, setActiveTask, setActiveProject]);

    const handleReopenClosedChat = useCallback(() => {
        if (!workspace.workspaceKey) return;
        useClosedChatStore
            .getState()
            .restoreLast(workspace.workspaceKey)
            .catch((error: unknown) =>
                alert({
                    title: "The chat can't be reopened",
                    description: error instanceof Error ? error.message : String(error),
                }),
            );
    }, [workspace.workspaceKey]);

    const handleOpenNewTask = useCallback(() => {
        requestNewTask();
    }, [requestNewTask]);

    const handleOpenDefaultTerminal = useCallback(async () => {
        if (!workspace.scope) return;

        let shell = defaultShellPath;
        if (!shell) {
            if (!backendId) return;
            const res = await sendRequest<ShellListResponse>(backendId, MSG.SHELLS_LIST, {});
            shell = resolveTerminalShellPath(res.shells, res.systemShellPath, configuredShell);
        }
        if (!shell) return;

        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : workspace.scope === "project"
                  ? { projectId: workspace.project.id }
                  : { master: true as const };
        setFocusedPanel("workspace");
        const targetKey = workspace.workspaceKey
            ? focusedPaneKey(workspace.workspaceKey)
            : undefined;
        await createSession(
            owner,
            "shell",
            getShellSessionLabel(shell),
            undefined,
            shell,
            undefined,
            undefined,
            undefined,
            targetKey,
        );
    }, [
        backendId,
        configuredShell,
        createSession,
        defaultShellPath,
        setFocusedPanel,
        workspace.project,
        workspace.scope,
        workspace.task,
        workspace.workspaceKey,
    ]);

    const handleOpenDefaultAgent = useCallback(async () => {
        if (!workspace.scope) return;

        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : workspace.scope === "project"
                  ? { projectId: workspace.project.id }
                  : { master: true as const };
        setFocusedPanel("workspace");
        const targetKey = workspace.workspaceKey
            ? focusedPaneKey(workspace.workspaceKey)
            : undefined;
        await createSession(
            owner,
            defaultAgent,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            targetKey,
        );
    }, [
        createSession,
        defaultAgent,
        setFocusedPanel,
        workspace.project,
        workspace.scope,
        workspace.task,
        workspace.workspaceKey,
    ]);

    return {
        handleCloseActiveTab,
        handleReopenClosedChat,
        handleOpenNewTask,
        handleOpenDefaultTerminal,
        handleOpenDefaultAgent,
    };
}

export { useWorkspaceTabOps };
