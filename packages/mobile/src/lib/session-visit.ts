import type { SdkConnectionState } from "@taskflow/session-ui/core";

import type { SessionView } from "./session-view";

interface SessionVisitInput {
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
 * True when the chat on screen is current: the app's first load finished (no "Loading…"), the
 * view is the chat, its snapshot loaded, and the latest subscribe (a reconnect's resync too)
 * has landed, so a cached chat from before a drop doesn't count.
 */
export function isChatCurrent(input: {
    initialLoaded: boolean;
    view: SessionView;
    connectionState: SdkConnectionState | undefined;
    synced: boolean;
}): boolean {
    return (
        input.initialLoaded &&
        input.view === "chat" &&
        input.connectionState === "ready" &&
        input.synced
    );
}

/** True when the owner is looking at a live SDK session as it is now. */
export function isSessionOnScreen(input: SessionVisitInput): boolean {
    return (
        input.mode === "sdk" &&
        input.state === "live" &&
        input.screenFocused &&
        !input.obscured &&
        input.appActive &&
        input.connected &&
        input.chatReady
    );
}

/**
 * True when the owner can actually see a live SDK session's unseen outcome, so the app may tell
 * the backend it was seen. Input (an open request) is never cleared by a visit.
 */
export function shouldVisitSession(input: SessionVisitInput): boolean {
    return input.outcome !== undefined && isSessionOnScreen(input);
}
