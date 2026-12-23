import {
    MSG,
    type AgentLaunchOptions,
    type SdkAgentType,
    type SessionCreateResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

import type { ClosedChatOwner } from "./closed-chats";

/** Where a session of this machine lives: a task, a project or the master workspace. */
export type MobileSessionOwner = ClosedChatOwner | { master: true };

interface LaunchSdkSessionParams {
    owner: MobileSessionOwner;
    agentType: SdkAgentType;
    agentOptions?: AgentLaunchOptions;
    label?: string;
    /** Sent as the first message. */
    prompt?: string;
    /**
     * Reuse the same id when retrying a launch whose outcome is unknown (dropped connection,
     * lost reply). The backend then returns the session the first attempt created, or joins it
     * while it is still starting, instead of launching a second one.
     */
    launchId: string;
}

export function newLaunchId(): string {
    return crypto.randomUUID();
}

export async function launchSdkSession(
    transport: SdkTransport,
    params: LaunchSdkSessionParams,
): Promise<string> {
    // Mobile never passes cwd; backend resolves cwd from the owner.
    const created = await transport.sendRequest<SessionCreateResponse>(MSG.SESSION_CREATE, {
        ...params.owner,
        type: params.agentType,
        mode: "sdk",
        launchId: params.launchId,
        ...(params.agentOptions ? { agentOptions: params.agentOptions } : {}),
        ...(params.label ? { label: params.label } : {}),
        ...(params.prompt ? { prompt: params.prompt } : {}),
    });
    return created.sessionId;
}
