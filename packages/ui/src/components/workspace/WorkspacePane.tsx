import type { Tab } from "@/stores/session-store";
import type { PaneId } from "@/stores/ui-store";
import type {
    ActionDefinition,
    AgentCommand,
    AgentLaunchOptions,
    FlowDefinition,
    FlowRun,
    AgentType,
} from "@taskflow/shared";
import { alert } from "@/stores/dialog-store";
import { useSessionStore } from "@/stores/session-store";
import type { RunActionOverride } from "@/lib/run-menu";
import { TabBar } from "./TabBar";
import { TabContent } from "./TabContent";
import { requestCloseTab } from "./close-tab";
import { baseWorkspaceKey } from "@/stores/session-helpers";
import { MASTER_WORKSPACE_KEY } from "@/hooks/useActiveWorkspace";
import { cn } from "@/lib/utils";

interface WorkspacePaneProps {
    workspaceKey: string;
    paneId: PaneId;
    isFocused: boolean;
    onFocus: () => void;
    tabs: Tab[];
    activeTabId: string;
    projectPath?: string | null;
    onNewTab: (
        type: AgentType | "browser" | "shell",
        shellPath?: string,
        agentOptions?: AgentLaunchOptions,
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
    isElectron?: boolean;
    externalDnd?: boolean;
    style?: React.CSSProperties;
    className?: string;
}

export type { WorkspacePaneProps };

export function WorkspacePane({
    workspaceKey,
    paneId,
    isFocused,
    onFocus,
    tabs,
    activeTabId,
    projectPath,
    onNewTab,
    onRunScript,
    onRunAction,
    onRunAgentCommand,
    onStartFlow,
    onManageFlows,
    scripts,
    defaultRuntime,
    flows,
    standaloneActions,
    agentCommands,
    activeFlowRun,
    showRunButton,
    allowSessionTabs,
    isElectron,
    externalDnd,
    style,
    className,
}: WorkspacePaneProps) {
    const setActiveTab = useSessionStore((s) => s.setActiveTab);
    const renameTab = useSessionStore((s) => s.renameTab);
    const reorderTabs = useSessionStore((s) => s.reorderTabs);

    const handleTabClose = (id: string) => {
        const tab = tabs.find((t) => t.id === id);
        if (tab) requestCloseTab(workspaceKey, tab);
    };

    const handleTabRename = (id: string, newLabel: string) => {
        renameTab(workspaceKey, id, newLabel).catch((error: unknown) =>
            alert({
                title: `The name "${newLabel}" wasn't saved`,
                description: error instanceof Error ? error.message : String(error),
            }),
        );
    };

    const tabBarClassName = cn(
        !isFocused && "opacity-70",
        isElectron && paneId === "left" && "[-webkit-app-region:drag]",
    );

    return (
        <div
            className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
            style={style}
            onPointerDown={onFocus}>
            <TabBar
                showGallerySlot={
                    isFocused && baseWorkspaceKey(workspaceKey) === MASTER_WORKSPACE_KEY
                }
                tabs={tabs}
                activeTabId={activeTabId}
                projectPath={projectPath}
                onTabClick={(id) => setActiveTab(workspaceKey, id)}
                onTabClose={handleTabClose}
                onTabRename={handleTabRename}
                onTabReorder={(activeId, overId) => reorderTabs(workspaceKey, activeId, overId)}
                onNewTab={onNewTab}
                onRunScript={onRunScript}
                onRunAction={onRunAction}
                onRunAgentCommand={onRunAgentCommand}
                onStartFlow={onStartFlow}
                onManageFlows={onManageFlows}
                scripts={scripts}
                defaultRuntime={defaultRuntime}
                flows={flows}
                standaloneActions={standaloneActions}
                agentCommands={agentCommands}
                activeFlowRun={activeFlowRun}
                showRunButton={showRunButton}
                allowSessionTabs={allowSessionTabs}
                className={tabBarClassName}
                externalDnd={externalDnd}
            />
            <TabContent
                tabs={tabs}
                activeTabId={activeTabId}
                workspaceKey={workspaceKey}
                paneFocused={isFocused}
            />
        </div>
    );
}
