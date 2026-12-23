import type { MobileSessionOwner } from "@taskflow/mobile-core";
import type { AgentLaunchOptions, SdkAgentType } from "@taskflow/shared";

export interface LaunchRequest {
    owner: MobileSessionOwner;
    agentType: SdkAgentType;
    agentOptions?: AgentLaunchOptions;
    label?: string;
    prompt?: string;
}

/** A launch whose outcome is unknown, kept whole so that a retry repeats exactly it. */
export interface FailedLaunch {
    readonly request: LaunchRequest;
    readonly launchId: string;
}

/**
 * The backend fingerprints everything in the request, and rejects a reused launch id with a
 * different fingerprint. So a retry of the same request reuses its id (the launch is deduplicated),
 * and anything else gets a new one.
 */
export function launchIdFor(
    request: LaunchRequest,
    lastFailed: FailedLaunch | null,
    newId: () => string,
): string {
    return lastFailed && JSON.stringify(lastFailed.request) === JSON.stringify(request)
        ? lastFailed.launchId
        : newId();
}
