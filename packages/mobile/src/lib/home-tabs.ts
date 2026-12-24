import type { ConnectionState } from "./connection-controller";

export type HomeTab = "projects" | "attention" | "limits" | "settings";

/** What Home shows: nothing yet, the pair screen, or the main tabs. */
export function homeChrome(kind: ConnectionState["kind"]): "blank" | "pair" | "tabs" {
    switch (kind) {
        case "starting":
            return "blank";
        case "no-machines":
            return "pair";
        default:
            // Settings must stay reachable whatever happens to the current machine.
            return "tabs";
    }
}

/**
 * Whether Home now shows another connection: another machine, or the same one paired or tried
 * again. After a revoked or incompatible machine the navigator isn't reset, so Home asks this.
 */
export function startsConnection(prev: ConnectionState, next: ConnectionState): boolean {
    if (!("machine" in next)) return false;
    if (!("machine" in prev) || prev.machine.id !== next.machine.id) return true;
    return next.kind === "connecting" && prev.kind !== "connecting";
}
