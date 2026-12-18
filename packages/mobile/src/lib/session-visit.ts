export interface SessionVisitInput {
    /** The session's unseen outcome id, if the backend reported one. */
    outcome: string | undefined;
    mode: "sdk" | "cli";
    state: "live" | "interrupted" | "resuming";
    /** The screen showing the session is the focused navigation screen. */
    screenFocused: boolean;
    /** The app is in the foreground. */
    appActive: boolean;
    /** A sheet covers the session. */
    obscured: boolean;
    /** The connection's gate is open (`readyEpoch > 0`). */
    connected: boolean;
    /** The chat itself is on screen and its snapshot has loaded. */
    chatReady: boolean;
}

/**
 * True when the owner can actually see a live SDK session's unseen outcome, so the app may tell
 * the backend it was seen. Input (an open request) is never cleared by a visit.
 */
export function shouldVisitSession(input: SessionVisitInput): boolean {
    return (
        input.mode === "sdk" &&
        input.state === "live" &&
        input.outcome !== undefined &&
        input.screenFocused &&
        !input.obscured &&
        input.appActive &&
        input.connected &&
        input.chatReady
    );
}
