import type { SdkSessionMeta } from "../types";

/** A turn is running while the session works or has an active turn id. */
export function isSessionRunning(
    meta: Pick<SdkSessionMeta, "state" | "activeTurnId"> | undefined,
): boolean {
    return (
        meta?.state === "working" ||
        (meta?.activeTurnId !== null && meta?.activeTurnId !== undefined)
    );
}

/** Identifies the running turn, so interrupt state only applies to the turn it was made for. */
export function turnKeyFor(
    isRunning: boolean,
    activeTurnId: string | null | undefined,
): string | null {
    return isRunning ? (activeTurnId ?? "running") : null;
}

export function sessionTurnKey(
    meta: Pick<SdkSessionMeta, "state" | "activeTurnId"> | undefined,
): string | null {
    return turnKeyFor(isSessionRunning(meta), meta?.activeTurnId);
}
