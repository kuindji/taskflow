import type { LaunchRequest } from "@taskflow/mobile-core";
import {
    supportsSdkMode,
    type ActionDefinition,
    type AgentLaunchOptions,
    type AgentType,
    type SdkAgentType,
} from "@taskflow/shared";

export type RunnableAction = ActionDefinition & { sessionType: SdkAgentType };

/**
 * The standalone actions a phone can start in a project's workspaces, or in master (null), by
 * name. An action runs as a chat here whatever its saved mode, and one that can't is left out.
 */
export function workspaceActions(
    actions: readonly ActionDefinition[],
    projectId: string | null,
    installed: readonly AgentType[],
): RunnableAction[] {
    return actions
        .filter(
            (action): action is RunnableAction =>
                action.standalone === true &&
                (!action.projectId || action.projectId === projectId) &&
                supportsSdkMode(action.sessionType) &&
                installed.includes(action.sessionType),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** A chat refuses Antigravity's remote control, also when the machine's settings turn it on. */
function chatOptions(action: RunnableAction): AgentLaunchOptions | undefined {
    if (action.sessionType !== "antigravity") return action.agentOptions;
    const saved = action.agentOptions?.type === "antigravity" ? action.agentOptions : undefined;
    return { ...saved, type: "antigravity", remoteControl: false };
}

export function actionLaunch(action: RunnableAction): Omit<LaunchRequest, "owner"> {
    const agentOptions = chatOptions(action);
    return {
        target: { kind: "chat", agentType: action.sessionType },
        ...(agentOptions && { agentOptions }),
        label: action.name,
        prompt: action.prompt,
    };
}
