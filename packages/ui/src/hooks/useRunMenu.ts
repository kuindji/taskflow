import { useCallback, useEffect, useMemo, useState } from "react";
import type {
    ActionDefinition,
    AgentCommand,
    AgentCommandsListResponse,
    FlowInputDefinition,
    ScriptsListResponse,
} from "@taskflow/shared";
import { DEFAULT_TERMINAL_SHELL, MSG } from "@taskflow/shared";
import { sendRequest } from "@/lib/connection-registry";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useFlowStore, filterByProject } from "@/stores/flow-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { runInShell } from "@/lib/run-in-shell";
import {
    hasRunMenuItems,
    resolveActionLaunch,
    type RunActionOverride,
    type RunMenuCallbacks,
    type RunMenuData,
} from "@/lib/run-menu";
import { useConnectivity } from "@/hooks/useConnectivity";

const emptyScripts: Record<string, string> = {};
const emptyAgentCommands: AgentCommand[] = [];

interface UseRunMenuOptions {
    /** The row's machine: its flows, defaults and runs are that machine's. */
    backendId: string;
    projectId: string;
    projectPath: string;
    taskId?: string;
    enabled: boolean;
    /** Incremented by the caller each time a context menu opens to gate stale entries while refreshing. */
    openEpoch?: number;
    /** Called instead of internal state when a flow requires inputs (for menus that unmount on close). */
    onRequestFlowInput?: (state: FlowInputState) => void;
}

interface FlowInputState {
    flowId: string;
    flowName: string;
    inputs: FlowInputDefinition[];
    owner: { taskId?: string; projectId?: string; flowId: string };
}

interface ResolvedSources {
    key: string;
    scripts: Record<string, string>;
    agentCommands: AgentCommand[];
}

interface UseRunMenuResult {
    data: RunMenuData;
    callbacks: RunMenuCallbacks;
    hasItems: boolean;
    flowInputState: FlowInputState | null;
    onFlowInputSubmit: (values: Record<string, string>) => void;
    onFlowInputCancel: () => void;
}

function useRunMenu({
    backendId,
    projectId,
    projectPath,
    taskId,
    enabled,
    openEpoch = 0,
    onRequestFlowInput,
}: UseRunMenuOptions): UseRunMenuResult {
    const [resolved, setResolved] = useState<ResolvedSources | null>(null);
    const [flowInputState, setFlowInputState] = useState<FlowInputState | null>(null);

    const agents = useAgentAvailability(backendId);
    const online = useConnectivity();
    const defaultRuntime = useSettingsStore(
        (s) => s.byBackend[backendId]?.general.defaultRuntime ?? "bun",
    );
    const configuredShell = useSettingsStore(
        (s) => s.byBackend[backendId]?.terminal.defaultShell ?? DEFAULT_TERMINAL_SHELL,
    );

    const ownerId = taskId ?? projectId;
    const activeFlowRun = useFlowStore((s) => s.activeRuns[ownerId] ?? null);
    const allFlows = useFlowStore((s) => s.flows);
    const allActions = useFlowStore((s) => s.actions);

    const flowDefinitions = useMemo(
        () => filterByProject(allFlows, projectId, backendId),
        [allFlows, projectId, backendId],
    );
    const standaloneActions = useMemo(
        () => filterByProject(allActions, projectId, backendId).filter((a) => a.standalone),
        [allActions, projectId, backendId],
    );

    const requestKey =
        enabled && projectPath && backendId ? `${backendId}\0${projectPath}\0${openEpoch}` : null;

    // Fetch scripts and agent commands lazily when context menu opens.
    // The project's package scripts and agent commands are read from the row's
    // machine: the path is only meaningful there. A failed read lists none.
    useEffect(() => {
        if (!requestKey) {
            return;
        }
        let cancelled = false;
        void Promise.all([
            sendRequest<ScriptsListResponse>(backendId, MSG.SCRIPTS_LIST, {
                path: projectPath,
            }).then(
                (res) => res.scripts,
                () => emptyScripts,
            ),
            sendRequest<AgentCommandsListResponse>(backendId, MSG.AGENT_COMMANDS_LIST, {
                path: projectPath,
            }).then(
                (res) => res.commands,
                () => emptyAgentCommands,
            ),
        ]).then(([nextScripts, nextCommands]) => {
            if (cancelled) return;
            setResolved({
                key: requestKey,
                scripts: nextScripts,
                agentCommands: nextCommands,
            });
        });
        return () => {
            cancelled = true;
        };
    }, [requestKey, backendId, projectPath]);

    // Refresh flow/action definitions lazily when the menu actually opens.
    useEffect(() => {
        if (!enabled || !backendId) return;
        const store = useFlowStore.getState();
        void store.fetchFlows(backendId).catch(() => undefined);
        void store.fetchActions(backendId).catch(() => undefined);
    }, [enabled, openEpoch, backendId]);

    const isFresh = requestKey !== null && resolved?.key === requestKey;
    const loading = requestKey !== null && !isFresh;
    const scripts = isFresh ? resolved.scripts : emptyScripts;
    const agentCommands = isFresh ? resolved.agentCommands : emptyAgentCommands;

    const data: RunMenuData = useMemo(
        () => ({
            backendId,
            projectId,
            scripts,
            defaultRuntime,
            agentCommands,
            flows: flowDefinitions,
            standaloneActions,
            activeFlowRun,
            agents,
            online,
            loading,
        }),
        [
            backendId,
            projectId,
            scripts,
            defaultRuntime,
            agentCommands,
            flowDefinitions,
            standaloneActions,
            activeFlowRun,
            agents,
            online,
            loading,
        ],
    );

    const navigate = useCallback(
        (focusWorkspace: boolean) => {
            // A project row's run shows that project, not a task left open before.
            useTaskStore.getState().setActiveTask(taskId ?? null);
            useUIStore.getState().setActiveProject(projectId);
            if (focusWorkspace) {
                useUIStore.getState().setFocusedPanel("workspace");
            }
        },
        [taskId, projectId],
    );

    // Sessions started from a row run on the row's machine, not wherever the
    // open workspace happens to be.
    const owner = useMemo(
        () => (taskId ? { taskId, backendId } : { projectId, backendId }),
        [taskId, projectId, backendId],
    );

    const onRunScript = useCallback(
        (name: string) => {
            navigate(true);
            void runInShell({
                backendId,
                owner,
                configuredShell,
                label: name,
                command: `${defaultRuntime} run ${name}\r`,
            });
        },
        [navigate, backendId, owner, configuredShell, defaultRuntime],
    );

    const onRunAgentCommand = useCallback(
        (cmd: AgentCommand) => {
            navigate(true);
            void useSessionStore
                .getState()
                .createSession(
                    owner,
                    "claude",
                    cmd.name,
                    `/${cmd.name}`,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    "cli",
                );
        },
        [navigate, owner],
    );

    const onRunAction = useCallback(
        (action: ActionDefinition, override?: RunActionOverride) => {
            navigate(true);
            const launch = resolveActionLaunch(action, override);
            if (launch.kind === "shell") {
                void runInShell({
                    backendId,
                    owner,
                    configuredShell,
                    label: action.name,
                    command: launch.command,
                });
            } else {
                void useSessionStore
                    .getState()
                    .createSession(
                        owner,
                        launch.agentType,
                        action.name,
                        action.prompt,
                        undefined,
                        launch.agentOptions,
                        undefined,
                        undefined,
                        undefined,
                        launch.mode,
                        launch.cliFallback,
                    );
            }
        },
        [navigate, backendId, owner, configuredShell],
    );

    const onStartFlow = useCallback(
        (flowId: string) => {
            const flow = useFlowStore
                .getState()
                .flows.find((f) => f.backendId === backendId && f.id === flowId);
            const flowOwner = taskId ? { taskId, flowId } : { projectId, flowId };

            if (flow?.inputs && flow.inputs.length > 0) {
                const nextState: FlowInputState = {
                    flowId,
                    flowName: flow.name,
                    inputs: flow.inputs,
                    owner: flowOwner,
                };
                if (onRequestFlowInput) {
                    onRequestFlowInput(nextState);
                } else {
                    setFlowInputState(nextState);
                }
                return;
            }

            navigate(true);
            void useFlowStore.getState().startFlow(backendId, flowOwner);
        },
        [navigate, taskId, projectId, backendId, onRequestFlowInput],
    );

    const onFlowInputSubmit = useCallback(
        (values: Record<string, string>) => {
            if (!flowInputState) return;
            navigate(true);
            void useFlowStore.getState().startFlow(backendId, {
                ...flowInputState.owner,
                inputValues: values,
            });
            setFlowInputState(null);
        },
        [flowInputState, navigate, backendId],
    );

    const onFlowInputCancel = useCallback(() => {
        setFlowInputState(null);
    }, []);

    const callbacks: RunMenuCallbacks = useMemo(
        () => ({
            onRunScript,
            onRunAgentCommand,
            onRunAction,
            onStartFlow,
        }),
        [onRunScript, onRunAgentCommand, onRunAction, onStartFlow],
    );

    return {
        data,
        callbacks,
        hasItems: hasRunMenuItems(data),
        flowInputState,
        onFlowInputSubmit,
        onFlowInputCancel,
    };
}

export { useRunMenu };
export type { FlowInputState };
