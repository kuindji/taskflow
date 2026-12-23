import {
    supportsSdkMode,
    type ActionDefinition,
    type AgentLaunchOptions,
    type SdkAgentType,
} from "@taskflow/shared";

import type { LaunchRequest } from "./launch-retry";

/** How long a tap on "New session" waits to learn whether the workspace has actions. */
const ACTIONS_WAIT_MS = 1000;

export type RunnableAction = ActionDefinition & { sessionType: SdkAgentType };

/**
 * The standalone actions a phone can start in a project's workspaces, or in master (null), by
 * name. A phone shows only chats, so an action runs as one here whatever its saved mode, and one
 * that can't is left out.
 */
export function workspaceActions(
    actions: readonly ActionDefinition[],
    projectId: string | null,
    installed: readonly SdkAgentType[],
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

export function actionLaunch(
    action: RunnableAction,
): Pick<LaunchRequest, "agentType" | "agentOptions" | "label" | "prompt"> {
    const agentOptions = chatOptions(action);
    return {
        agentType: action.sessionType,
        ...(agentOptions && { agentOptions }),
        label: action.name,
        prompt: action.prompt,
    };
}

/** Asks the machine for its actions; when it is slow to answer, assumes there are some. */
export async function mayHaveActions(
    refresh: () => Promise<unknown>,
    count: () => number,
    waitMs = ACTIONS_WAIT_MS,
): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), waitMs);
    });
    const answered = refresh().then(() => count() > 0);
    const result = await Promise.race([answered, late]);
    clearTimeout(timer);
    return result;
}
