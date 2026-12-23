import type { LaunchRequest } from "@taskflow/mobile-core";

/**
 * The backend fingerprints owner, agent, mode and options, and rejects a reused launch id with a
 * different fingerprint. So a retry of the same request reuses its id (the launch is deduplicated),
 * and anything else gets a new one.
 */
export function launchIdFor(
    request: LaunchRequest,
    lastFailed: { request: string; launchId: string } | null,
    newId: () => string,
): string {
    return lastFailed && lastFailed.request === JSON.stringify(request)
        ? lastFailed.launchId
        : newId();
}
