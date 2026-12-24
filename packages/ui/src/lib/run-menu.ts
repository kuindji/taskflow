import {
    ALL_AGENT_TYPES,
    savedModeLaunch,
    type ActionDefinition,
    type AgentAvailability,
    type AgentCommand,
    type AgentLaunchOptions,
    type AgentType,
    type FlowDefinition,
    type FlowRun,
    type SessionMode,
} from "@taskflow/shared";
import { isAgentAvailable } from "@/hooks/useAgentAvailability";

interface RunActionOverride {
    agentType?: AgentType;
    agentOptions?: AgentLaunchOptions;
}

type ResolvedActionLaunch =
    | { kind: "shell"; command: string | undefined }
    | {
          kind: "agent";
          agentType: AgentType;
          agentOptions: AgentLaunchOptions | undefined;
          /** Undefined lets the machine's default mode apply. */
          mode: SessionMode | undefined;
          cliFallback?: true;
      };

interface RunMenuData {
    backendId?: string;
    projectId?: string;
    scripts: Record<string, string>;
    defaultRuntime: string;
    agentCommands: AgentCommand[];
    flows: FlowDefinition[];
    standaloneActions: ActionDefinition[];
    activeFlowRun: FlowRun | null;
    agents: AgentAvailability[];
    online: boolean;
    loading?: boolean;
}

interface RunMenuCallbacks {
    onRunScript: (name: string) => void;
    onRunAgentCommand: (cmd: AgentCommand) => void;
    onStartFlow: (flowId: string) => void;
    onRunAction: (action: ActionDefinition, override?: RunActionOverride) => void;
}

/**
 * A finished run stays in the store for its results panel; only a live run
 * holds the owner, so only a live run hides the flows.
 */
function offersFlows(data: RunMenuData): boolean {
    const status = data.activeFlowRun?.status;
    return data.flows.length > 0 && status !== "running" && status !== "paused";
}

/** A shell action runs on the machine itself; only agents need the internet. */
function canRunAction(
    action: ActionDefinition,
    online: boolean,
    agents?: AgentAvailability[],
): boolean {
    if (action.sessionType === "shell") return true;
    if (!online) return false;
    if (agents && agents.length > 0) {
        return ALL_AGENT_TYPES.some((type) => isAgentAvailable(agents, type));
    }
    return true;
}

function hasRunMenuItems(data: RunMenuData): boolean {
    const scriptNames = Object.keys(data.scripts);
    const hasClaudeAgent = isAgentAvailable(data.agents, "claude");
    return (
        scriptNames.length > 0 ||
        (data.agentCommands.length > 0 && hasClaudeAgent) ||
        offersFlows(data) ||
        data.standaloneActions.length > 0
    );
}

function resolveActionLaunch(
    action: ActionDefinition,
    override?: RunActionOverride,
): ResolvedActionLaunch {
    if (action.sessionType === "shell") {
        return {
            kind: "shell",
            command: action.prompt ? `${action.prompt}\r` : undefined,
        };
    }

    const agentType = override?.agentType ?? action.sessionType;
    // Switching to another agent without explicit options drops the saved
    // options from the action's original agent type so defaults come from Settings.
    const agentOptions =
        override?.agentOptions !== undefined
            ? override.agentOptions
            : override?.agentType && override.agentType !== action.sessionType
              ? undefined
              : action.agentOptions;

    const { mode, cliFallback } = savedModeLaunch(action.sessionMode, agentType);
    return { kind: "agent", agentType, agentOptions, mode, cliFallback };
}

export { canRunAction, hasRunMenuItems, offersFlows, resolveActionLaunch };
export type { ResolvedActionLaunch, RunActionOverride, RunMenuCallbacks, RunMenuData };
