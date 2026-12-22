import type { ConnectionState } from "./connection-controller";

export type HomeTab = "projects" | "limits" | "settings";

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
