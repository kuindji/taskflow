import { useCallback, useEffect, useState } from "react";
import type {
    ActionDefinition,
    AgentCommand,
    AgentLaunchOptions,
    FileStatResponse,
    FlowInputDefinition,
} from "@taskflow/shared";
import { DEFAULT_TERMINAL_SHELL, MSG } from "@taskflow/shared";
import { useSessionStore } from "@/stores/session-store";
import { useActiveArchivedTask, useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useTaskStore } from "@/stores/task-store";
import { focusedPaneKey, useUIStore } from "@/stores/ui-store";
import { sendRequest } from "@/lib/connection-registry";
import { openHostedBrowserTab } from "@/lib/hosted-browser";
import { ArchivedTaskView } from "./ArchivedTaskView";
import { TaskHeader } from "./TaskHeader";
import { SplitContainer } from "./SplitContainer";
import { FlowInputDialog } from "@/components/flows/FlowInputDialog";
import { getShellSessionLabel } from "@/lib/terminal-shells";
import { runInShell } from "@/lib/run-in-shell";
import { useFlowStore } from "@/stores/flow-store";
import type { FlowStartParams } from "@/stores/flow-store";
import { useSettingsStore } from "@/stores/settings-store";
import useIsElectron from "@/hooks/useIsElectron";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";

import { useSessionSync } from "./hooks/useSessionSync";
import { useWorkspaceKeyboardShortcuts } from "./hooks/useWorkspaceKeyboardShortcuts";
import { useWorkspaceTabOps } from "./hooks/useWorkspaceTabOps";

export function Workspace() {
    const isElectron = useIsElectron();
    const workspace = useActiveWorkspace();
    const archivedTask = useActiveArchivedTask();
    const createSession = useSessionStore((s) => s.createSession);
    const addTab = useSessionStore((s) => s.addTab);
    const updateTask = useTaskStore((s) => s.updateTask);
    const deleteTask = useTaskStore((s) => s.deleteTask);
    const setFocusedPanel = useUIStore((s) => s.setFocusedPanel);
    const toggleFlowManagement = useUIStore((s) => s.toggleFlowManagement);
    const [worktreeMissingDialogOpen, setWorktreeMissingDialogOpen] = useState(false);
    const [flowInputState, setFlowInputState] = useState<{
        flowId: string;
        flowName: string;
        inputs: FlowInputDefinition[];
        owner: Omit<FlowStartParams, "inputValues">;
        backendId: string;
    } | null>(null);

    const {
        scripts,
        agentCommands,
        defaultShellPath,
        flowRunsReady,
        flowDefinitions,
        standaloneActions,
        activeFlowRun,
        hasScripts,
        backendId,
    } = useSessionSync(workspace);
    // Launch defaults are the workspace machine's: that machine runs the session.
    const configuredShell = useSettingsStore(
        (s) =>
            (backendId ? s.byBackend[backendId] : undefined)?.terminal.defaultShell ??
            DEFAULT_TERMINAL_SHELL,
    );
    const defaultRuntime = useSettingsStore(
        (s) => (backendId ? s.byBackend[backendId] : undefined)?.general.defaultRuntime ?? "bun",
    );

    const {
        handleCloseActiveTab,
        handleOpenNewTask,
        handleOpenDefaultTerminal,
        handleOpenDefaultAgent,
    } = useWorkspaceTabOps({
        workspace,
        defaultShellPath,
        configuredShell,
    });

    useWorkspaceKeyboardShortcuts({
        handleCloseActiveTab,
        handleOpenNewTask,
        handleOpenDefaultTerminal,
        handleOpenDefaultAgent,
        isElectron,
        workspaceKey: workspace.workspaceKey,
    });

    const taskId = workspace.scope === "task" ? workspace.task?.id : undefined;

    const worktreeFailed =
        workspace.scope === "task" &&
        workspace.task?.worktree.enabled &&
        !workspace.task.worktree.path &&
        Boolean(workspace.task.worktree.setupError);

    const worktreePending =
        workspace.scope === "task" &&
        workspace.task?.worktree.enabled &&
        !workspace.task.worktree.path &&
        !workspace.task.worktree.setupError;

    const handleDisableFailedWorktree = useCallback(() => {
        if (!workspace.task || !backendId) return;
        void sendRequest(backendId, MSG.TASK_DISABLE_FAILED_WORKTREE, {
            taskId: workspace.task.id,
        });
    }, [workspace.task, backendId]);

    // Validate worktree existence when task is activated
    useEffect(() => {
        if (
            workspace.scope !== "task" ||
            !workspace.task?.worktree.enabled ||
            !workspace.task.worktree.path ||
            !backendId
        ) {
            return;
        }

        let cancelled = false;
        // The worktree path is the task's machine's.
        sendRequest<FileStatResponse>(backendId, MSG.FILE_STAT, {
            path: workspace.task.worktree.path,
        })
            .then(({ exists }) => {
                if (!cancelled && !exists) {
                    setWorktreeMissingDialogOpen(true);
                }
            })
            .catch(() => {
                // Ignore errors — worktree path might just not exist yet
            });

        return () => {
            cancelled = true;
        };
    }, [
        workspace.scope,
        workspace.task?.id,
        workspace.task?.worktree.enabled,
        workspace.task?.worktree.path,
        backendId,
    ]);

    const handleWorktreeReset = useCallback(() => {
        if (!workspace.task) return;
        void updateTask(workspace.task, {
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        setWorktreeMissingDialogOpen(false);
    }, [workspace.task, updateTask]);

    const handleWorktreeDeleteTask = useCallback(() => {
        if (!workspace.task) return;
        void deleteTask(workspace.task);
        setWorktreeMissingDialogOpen(false);
    }, [workspace.task, deleteTask]);

    const canShowGitControls =
        !!workspace.project &&
        (workspace.scope !== "task" ||
            !workspace.task?.worktree.enabled ||
            !!workspace.task.worktree.path);

    if (archivedTask) return <ArchivedTaskView task={archivedTask} />;

    if (!workspace.scope) {
        return (
            <>
                {isElectron && <TaskHeader />}
                <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                    Select a task or project from the sidebar
                </div>
            </>
        );
    }

    const handleNewTab = async (
        type: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity" | "browser" | "shell",
        shellPath?: string,
        agentOptions?: AgentLaunchOptions,
    ) => {
        if (!workspace.workspaceKey) return;
        if (type === "browser") {
            setFocusedPanel("workspace");
            const hosted = openHostedBrowserTab(workspace.workspaceKey, "about:blank", "New Tab");
            if (hosted) {
                await hosted;
                return;
            }
            addTab(focusedPaneKey(workspace.workspaceKey), {
                id: crypto.randomUUID(),
                type: "browser",
                label: "New Tab",
                url: "about:blank",
            });
        } else if (type === "shell" && shellPath) {
            setFocusedPanel("workspace");
            await createSession(
                workspace.scope === "task"
                    ? { taskId: workspace.task.id }
                    : workspace.scope === "project"
                      ? { projectId: workspace.project.id }
                      : { master: true as const },
                "shell",
                getShellSessionLabel(shellPath),
                undefined,
                shellPath,
                undefined,
                undefined,
                undefined,
                focusedPaneKey(workspace.workspaceKey),
            );
        } else {
            setFocusedPanel("workspace");
            await createSession(
                workspace.scope === "task"
                    ? { taskId: workspace.task.id }
                    : workspace.scope === "project"
                      ? { projectId: workspace.project.id }
                      : { master: true as const },
                type,
                undefined,
                undefined,
                undefined,
                agentOptions,
                undefined,
                undefined,
                focusedPaneKey(workspace.workspaceKey),
            );
        }
    };

    const handleRunAgentCommand = async (command: AgentCommand) => {
        if (!workspace.workspaceKey) return;
        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : workspace.scope === "project"
                  ? { projectId: workspace.project.id }
                  : { master: true as const };
        setFocusedPanel("workspace");
        await createSession(
            owner,
            "claude",
            command.name,
            `/${command.name}`,
            undefined,
            undefined,
            undefined,
            undefined,
            focusedPaneKey(workspace.workspaceKey),
        );
    };

    const handleRunAction = async (action: ActionDefinition) => {
        if (!workspace.workspaceKey) return;
        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : workspace.scope === "project"
                  ? { projectId: workspace.project.id }
                  : { master: true as const };
        setFocusedPanel("workspace");
        if (action.sessionType === "shell") {
            if (!backendId) return;
            await runInShell({
                backendId,
                owner,
                configuredShell,
                label: action.name,
                command: action.prompt ? `${action.prompt}\r` : undefined,
                targetWorkspaceKey: focusedPaneKey(workspace.workspaceKey),
            });
        } else {
            await createSession(
                owner,
                action.sessionType,
                action.name,
                action.prompt,
                undefined,
                action.agentOptions,
                undefined,
                undefined,
                focusedPaneKey(workspace.workspaceKey),
            );
        }
    };

    const handleStartFlow = (flowId: string) => {
        const owner = taskId
            ? { taskId, flowId }
            : workspace.project
              ? { projectId: workspace.project.id, flowId }
              : workspace.scope === "master"
                ? { master: true as const, flowId }
                : null;
        if (!owner || !backendId) return;

        const flow = useFlowStore
            .getState()
            .flows.find((f) => f.backendId === backendId && f.id === flowId);
        if (flow?.inputs && flow.inputs.length > 0) {
            setFlowInputState({
                flowId,
                flowName: flow.name,
                inputs: flow.inputs,
                owner,
                backendId,
            });
            return;
        }

        void useFlowStore.getState().startFlow(backendId, owner);
    };

    const handleFlowInputSubmit = (values: Record<string, string>) => {
        if (!flowInputState) return;
        void useFlowStore.getState().startFlow(flowInputState.backendId, {
            ...flowInputState.owner,
            inputValues: values,
        });
        setFlowInputState(null);
    };

    // Rendered by both the master and the task/project layouts: a flow with
    // inputs only starts once this dialog submits.
    const flowInputDialog = flowInputState && (
        <FlowInputDialog
            key={flowInputState.flowId}
            open
            backendId={flowInputState.backendId}
            flowName={flowInputState.flowName}
            inputs={flowInputState.inputs}
            onSubmit={handleFlowInputSubmit}
            onCancel={() => setFlowInputState(null)}
        />
    );

    if (workspace.scope === "master") {
        return (
            <>
                <SplitContainer
                    workspaceKey={workspace.workspaceKey}
                    projectPath={workspace.workingDir}
                    onNewTab={handleNewTab}
                    onRunScript={() => {}}
                    onRunAction={handleRunAction}
                    onRunAgentCommand={handleRunAgentCommand}
                    onStartFlow={handleStartFlow}
                    onManageFlows={toggleFlowManagement}
                    scripts={{}}
                    defaultRuntime={defaultRuntime}
                    flows={flowRunsReady ? flowDefinitions : []}
                    standaloneActions={standaloneActions}
                    agentCommands={agentCommands}
                    activeFlowRun={activeFlowRun ?? null}
                    showRunButton={
                        agentCommands.length > 0 ||
                        standaloneActions.length > 0 ||
                        (flowRunsReady && flowDefinitions.length > 0)
                    }
                    allowSessionTabs={true}
                    isElectron={isElectron}
                />
                {flowInputDialog}
            </>
        );
    }

    const openSingletonTab = (type: "changes" | "history", label: string) => {
        if (!workspace.workspaceKey) return;
        const store = useSessionStore.getState();
        const rightKey = `${workspace.workspaceKey}:right`;
        const allTabs = [
            ...(store.tabsByWorkspace[workspace.workspaceKey] ?? []),
            ...(store.tabsByWorkspace[rightKey] ?? []),
        ];
        const existingTab = allTabs.find((tab) => tab.type === type);
        if (existingTab) {
            const rightTabs = store.tabsByWorkspace[rightKey] ?? [];
            if (rightTabs.some((t) => t.id === existingTab.id)) {
                store.setActiveTab(rightKey, existingTab.id);
            } else {
                store.setActiveTab(workspace.workspaceKey, existingTab.id);
            }
            return;
        }
        store.addTab(focusedPaneKey(workspace.workspaceKey), {
            id: crypto.randomUUID(),
            type,
            label,
        });
    };

    const handleDiffTab = () => openSingletonTab("changes", "Changes");
    const handleHistoryTab = () => openSingletonTab("history", "History");

    const handleRunScript = async (scriptName: string) => {
        if (!workspace.workspaceKey || !backendId) return;
        const owner =
            workspace.scope === "task"
                ? { taskId: workspace.task.id }
                : { projectId: workspace.project.id };
        setFocusedPanel("workspace");
        await runInShell({
            backendId,
            owner,
            configuredShell,
            label: scriptName,
            command: `${defaultRuntime} run ${scriptName}\r`,
            targetWorkspaceKey: focusedPaneKey(workspace.workspaceKey),
        });
    };

    return (
        <>
            <TaskHeader
                task={workspace.task ?? undefined}
                project={workspace.project}
                onDiff={canShowGitControls ? handleDiffTab : undefined}
                onHistory={canShowGitControls ? handleHistoryTab : undefined}
            />
            {worktreePending ? (
                <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 text-sm">
                    <PenIcon name="spinner" className="h-5 w-5 animate-spin" />
                    Setting up worktree...
                </div>
            ) : (
                <>
                    {worktreeFailed && (
                        <div className="border-border bg-destructive/10 text-foreground flex items-center justify-between gap-3 border-b px-4 py-2 text-xs">
                            <div className="min-w-0 flex-1">
                                <span className="font-medium">Worktree setup failed: </span>
                                <span className="text-muted-foreground break-words">
                                    {workspace.task?.worktree.setupError}
                                </span>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={handleDisableFailedWorktree}>
                                Use Main Checkout
                            </Button>
                        </div>
                    )}
                    <SplitContainer
                        workspaceKey={workspace.workspaceKey}
                        projectPath={workspace.workingDir}
                        onNewTab={handleNewTab}
                        onRunScript={handleRunScript}
                        onRunAction={handleRunAction}
                        onRunAgentCommand={handleRunAgentCommand}
                        onStartFlow={handleStartFlow}
                        onManageFlows={toggleFlowManagement}
                        scripts={scripts}
                        defaultRuntime={defaultRuntime}
                        flows={flowRunsReady ? flowDefinitions : []}
                        standaloneActions={standaloneActions}
                        agentCommands={agentCommands}
                        activeFlowRun={activeFlowRun ?? null}
                        showRunButton={
                            hasScripts ||
                            standaloneActions.length > 0 ||
                            agentCommands.length > 0 ||
                            (flowRunsReady && flowDefinitions.length > 0)
                        }
                        allowSessionTabs={true}
                        isElectron={isElectron}
                    />
                </>
            )}
            {flowInputDialog}
            <AlertDialog
                open={worktreeMissingDialogOpen}
                onOpenChange={setWorktreeMissingDialogOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Worktree not found</AlertDialogTitle>
                        <AlertDialogDescription>
                            The worktree directory for this task no longer exists
                            {workspace.task?.worktree.branch && (
                                <> (branch: {workspace.task.worktree.branch})</>
                            )}
                            . It may have been removed externally.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogAction
                            onClick={handleWorktreeDeleteTask}
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                            Delete task
                        </AlertDialogAction>
                        <AlertDialogCancel onClick={handleWorktreeReset}>
                            Reset to project root
                        </AlertDialogCancel>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
