import {
    MSG,
    type AgentLaunchOptions,
    type AgentType,
    type SdkAgentType,
    type SessionCreatePayload,
    type SessionCreateResponse,
    type ThemeColors,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

import type { ClosedChatOwner } from "./closed-chats";

/** Where a session of this machine lives: a task, a project or the master workspace. */
export type MobileSessionOwner = ClosedChatOwner | { master: true };

export type LaunchTarget =
    | { kind: "chat"; agentType: SdkAgentType }
    | { kind: "terminal"; agentType: AgentType }
    | { kind: "shell" };

export interface LaunchRequest {
    owner: MobileSessionOwner;
    target: LaunchTarget;
    agentOptions?: AgentLaunchOptions;
    label?: string;
    /** Sent as the first message. */
    prompt?: string;
}

interface LaunchSessionParams extends LaunchRequest {
    /**
     * Reuse the same id when retrying a launch whose outcome is unknown (dropped connection,
     * lost reply). The backend then returns the session the first attempt created, or joins it
     * while it is still starting, instead of launching a second one.
     */
    launchId: string;
    /** What a terminal will be drawn with: an app may ask before anyone shows it. */
    terminalColors?: ThemeColors;
}

export function newLaunchId(): string {
    return crypto.randomUUID();
}

function sessionKind(target: LaunchTarget): Pick<SessionCreatePayload, "type" | "mode"> {
    switch (target.kind) {
        case "chat":
            return { type: target.agentType, mode: "sdk" };
        case "terminal":
            return { type: target.agentType, mode: "cli" };
        case "shell":
            return { type: "shell" };
    }
}

export async function launchSession(
    transport: SdkTransport,
    params: LaunchSessionParams,
): Promise<string> {
    const { owner, target, launchId, agentOptions, label, prompt, terminalColors } = params;
    // Mobile never passes cwd; backend resolves cwd from the owner.
    const payload: SessionCreatePayload = {
        ...owner,
        ...sessionKind(target),
        launchId,
        ...(agentOptions ? { agentOptions } : {}),
        ...(label ? { label } : {}),
        ...(prompt ? { prompt } : {}),
        ...(terminalColors && target.kind !== "chat" ? { terminalColors } : {}),
    };
    const created = await transport.sendRequest<SessionCreateResponse>(MSG.SESSION_CREATE, payload);
    return created.sessionId;
}
