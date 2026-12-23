import type { SessionView } from "./session-view";

export type SessionHold = { kind: "live" } | { kind: "transcript" } | { kind: "none" };

/** What the session screen keeps open on the machine for a view. */
export function sessionHold(view: SessionView): SessionHold {
    switch (view) {
        case "chat":
        case "starting":
            return { kind: "live" };
        case "transcript":
            return { kind: "transcript" };
        case "terminal":
        case "saved-terminal":
        case "gone":
            return { kind: "none" };
    }
}
