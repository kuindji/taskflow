import { useMemo, useEffect, useState } from "react";
import type {
    ActionDefinition,
    AgentCommand,
    AgentLaunchOptions,
    SessionMode,
    FlowDefinition,
    FlowRun,
    ShellInfo,
} from "@taskflow/shared";
import {
    DEFAULT_TERMINAL_SHELL,
    MSG,
    ALL_AGENT_TYPES,
    AGENT_DISPLAY_NAMES,
    type AgentType,
    type ShellListResponse,
} from "@taskflow/shared";
import { sendRequest } from "@/lib/connection-registry";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { useAgentAvailability, isAgentAvailable } from "@/hooks/useAgentAvailability";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu";
import { AgentOptionsDialog } from "./AgentOptionsDialog";
import { RunMenuItems } from "@/components/shared/RunMenuItems";
import type { MenuComponents } from "@/components/shared/RunMenuItems";
import { AgentOptionsSubItem } from "@/components/shared/AgentOptionsSubItem";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useSettingsStore } from "@/stores/settings-store";
import { useConnectivity } from "@/hooks/useConnectivity";
import { useLastValue } from "@/hooks/useLastValue";
import {
    getShellDisplayName,
    getShellNameFromPath,
    getTerminalShellSummary,
    resolveTerminalShellPath,
} from "@/lib/terminal-shells";
import type { RunActionOverride } from "@/lib/run-menu";
import { AGENT_META } from "./tab-constants";

const dropdownMenuComponents: MenuComponents = {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
};

interface AgentDropdownMenuProps {
    onNewTab: (
        type: AgentType | "browser" | "shell",
        shellPath?: string,
        agentOptions?: AgentLaunchOptions,
        mode?: SessionMode,
    ) => void;
    onRunScript: (scriptName: string) => void;
    onRunAction: (action: ActionDefinition, override?: RunActionOverride) => void;
    onRunAgentCommand: (command: AgentCommand) => void;
    onStartFlow: (flowId: string) => void;
    onManageFlows: () => void;
    scripts: Record<string, string>;
    defaultRuntime: string;
    flows: FlowDefinition[];
    standaloneActions: ActionDefinition[];
    agentCommands: AgentCommand[];
    activeFlowRun: FlowRun | null;
    showRunButton: boolean;
    allowSessionTabs: boolean;
}

function AgentDropdownMenu({
    onNewTab,
    onRunScript,
    onRunAction,
    onRunAgentCommand,
    onStartFlow,
    scripts,
    defaultRuntime,
    flows,
    standaloneActions,
    agentCommands,
    activeFlowRun,
    showRunButton,
    allowSessionTabs,
}: AgentDropdownMenuProps) {
    const [shells, setShells] = useState<ShellInfo[]>([]);
    const [systemShellPath, setSystemShellPath] = useState<string | null>(null);
    const [runOptionsAgent, setRunOptionsAgent] = useState<AgentType | null>(null);
    const shownOptionsAgent = useLastValue(runOptionsAgent);
    // Agents and shells are the workspace machine's: that is where the tab runs.
    const backendId = useWorkspaceBackend();
    const { scope, project } = useActiveWorkspace();
    const optionsProjectId = scope === "master" ? undefined : project?.id;
    const agents = useAgentAvailability(backendId);
    const online = useConnectivity();
    const configuredShell = useSettingsStore(
        (s) =>
            (backendId ? s.byBackend[backendId] : s.settings)?.terminal.defaultShell ??
            DEFAULT_TERMINAL_SHELL,
    );
    const favoriteAgents = useSettingsStore(
        (s) => s.settings?.general.favoriteAgents ?? ALL_AGENT_TYPES,
    );
    const nonFavoriteAgents = useMemo(
        () => ALL_AGENT_TYPES.filter((agent) => !favoriteAgents.includes(agent)),
        [favoriteAgents],
    );
    const hasAvailableNonFavorites = useMemo(
        () => nonFavoriteAgents.some((agent) => isAgentAvailable(agents, agent)),
        [nonFavoriteAgents, agents],
    );

    useEffect(() => {
        if (!allowSessionTabs || !backendId) {
            setShells([]);
            setSystemShellPath(null);
            return;
        }
        // A list answered after the workspace moved to another machine is that machine's.
        let cancelled = false;
        sendRequest<ShellListResponse>(backendId, MSG.SHELLS_LIST, {}).then(
            (res) => {
                if (cancelled) return;
                setShells(res.shells);
                setSystemShellPath(res.systemShellPath);
            },
            () => {
                if (cancelled) return;
                setShells([]);
                setSystemShellPath(null);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [allowSessionTabs, backendId]);

    const defaultShellPath = resolveTerminalShellPath(shells, systemShellPath, configuredShell);
    const defaultShellSummary = getTerminalShellSummary(shells, systemShellPath, configuredShell);

    const runMenuData = useMemo(
        () => ({
            backendId: backendId ?? undefined,
            projectId: optionsProjectId,
            scripts,
            defaultRuntime,
            agentCommands,
            flows,
            standaloneActions,
            activeFlowRun,
            agents,
            online,
        }),
        [
            backendId,
            optionsProjectId,
            scripts,
            defaultRuntime,
            agentCommands,
            flows,
            standaloneActions,
            activeFlowRun,
            agents,
            online,
        ],
    );

    return (
        <>
            {showRunButton && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Run"
                            tooltip="Run"
                            tooltipSide="bottom">
                            <PenIcon name="play" className="h-3.5 w-3.5" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                        <RunMenuItems
                            data={runMenuData}
                            callbacks={{
                                onRunScript,
                                onRunAgentCommand,
                                onStartFlow,
                                onRunAction,
                            }}
                            components={dropdownMenuComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {allowSessionTabs && (
                <>
                    {favoriteAgents.map((agentType) => {
                        const meta = AGENT_META[agentType];
                        const available = isAgentAvailable(agents, agentType);
                        const enabled = available && online;
                        const Icon = meta.icon;
                        const label = AGENT_DISPLAY_NAMES[agentType];
                        return (
                            <Button
                                key={agentType}
                                variant="ghost"
                                size="icon-xs"
                                className={meta.colorClass}
                                disabled={!enabled}
                                onClick={(e) => {
                                    if (!enabled) return;
                                    if (e.shiftKey) {
                                        setRunOptionsAgent(agentType);
                                    } else {
                                        onNewTab(agentType);
                                    }
                                }}
                                aria-label={`New ${label} session`}
                                tooltip={
                                    !available
                                        ? `${label} CLI not installed`
                                        : !online
                                          ? "No internet connection"
                                          : `New ${label} session (Shift+click for options)`
                                }
                                tooltipSide="bottom">
                                <Icon className="h-3.5 w-3.5" />
                            </Button>
                        );
                    })}
                </>
            )}
            {shells.length > 0 && (
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="New terminal"
                    tooltip="New terminal (Cmd+T)"
                    tooltipSide="bottom"
                    disabled={!defaultShellPath}
                    onClick={() => {
                        if (defaultShellPath) onNewTab("shell", defaultShellPath);
                    }}>
                    <PenIcon name="terminal" className="h-3.5 w-3.5" />
                </Button>
            )}
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => onNewTab("browser")}
                aria-label="New browser tab"
                tooltip="New browser tab"
                tooltipSide="bottom">
                <PenIcon name="globe" className="h-3.5 w-3.5" />
            </Button>
            {((hasAvailableNonFavorites && allowSessionTabs) || shells.length > 1) && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="More options"
                            tooltip="More options"
                            tooltipSide="bottom">
                            <PenIcon name="chevron" turn="down" className="h-3.5 w-3.5" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                        {allowSessionTabs &&
                            nonFavoriteAgents.map((agentType) => (
                                <AgentOptionsSubItem
                                    key={agentType}
                                    agentType={agentType}
                                    available={isAgentAvailable(agents, agentType)}
                                    online={online}
                                    contextLabel="New session"
                                    backendId={backendId ?? undefined}
                                    projectId={optionsProjectId}
                                    components={dropdownMenuComponents}
                                    onRunDefault={() => onNewTab(agentType)}
                                    onRunWithOptions={(options) =>
                                        onNewTab(agentType, undefined, options)
                                    }
                                />
                            ))}
                        {nonFavoriteAgents.length > 0 && allowSessionTabs && shells.length > 1 && (
                            <DropdownMenuSeparator />
                        )}
                        {shells.length > 1 && (
                            <>
                                <DropdownMenuItem
                                    disabled={!defaultShellPath}
                                    onSelect={() => {
                                        if (defaultShellPath) {
                                            onNewTab("shell", defaultShellPath);
                                        }
                                    }}>
                                    <PenIcon name="terminal" className="h-4 w-4" />
                                    Default Terminal
                                    <span className="text-ansi-comment group-focus:text-foreground ml-auto text-xs">
                                        {configuredShell === DEFAULT_TERMINAL_SHELL
                                            ? getShellNameFromPath(
                                                  defaultShellPath ?? systemShellPath ?? "",
                                              )
                                            : defaultShellSummary}
                                    </span>
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                {shells.map((shell) => (
                                    <DropdownMenuItem
                                        key={shell.path}
                                        onSelect={() => onNewTab("shell", shell.path)}>
                                        <PenIcon name="terminal" className="h-4 w-4" />
                                        {getShellDisplayName(shell)}
                                    </DropdownMenuItem>
                                ))}
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            <AgentOptionsDialog
                projectId={optionsProjectId}
                backendId={backendId ?? undefined}
                open={runOptionsAgent !== null}
                title={
                    shownOptionsAgent
                        ? `Run ${AGENT_DISPLAY_NAMES[shownOptionsAgent]} with options`
                        : "Run agent with options"
                }
                agentType={shownOptionsAgent}
                onOpenChange={(open) => {
                    if (!open) setRunOptionsAgent(null);
                }}
                onRun={(agentType, options, mode) => onNewTab(agentType, undefined, options, mode)}
            />
        </>
    );
}

export { AgentDropdownMenu };
