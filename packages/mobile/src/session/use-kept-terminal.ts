import { useCallback, useEffect, useState } from "react";

import type { SessionView } from "../lib/session-view";

/** How long a terminal that left the list may take to say that it ended. */
const EXIT_GRACE_MS = 3000;

interface KeptTerminal {
    /** The session's last view while it was in the list. */
    listed: SessionView;
    isGone: boolean;
    hasEnded: boolean;
    /** Nothing said that it ended: it was archived, or moved out of reach. */
    isLost: boolean;
    run: number;
}

/**
 * Keeps a terminal on screen after it ended, with its exit line, although its session leaves the
 * list. The list and the exit come in either order. A session that comes back is a new `run`.
 */
export function useKeptTerminal(view: SessionView): {
    view: SessionView;
    run: number;
    onEnded: () => void;
} {
    const [state, setState] = useState<KeptTerminal>({
        listed: view,
        isGone: view === "gone",
        hasEnded: false,
        isLost: false,
        run: 0,
    });
    // While rendering: an effect would come after the terminal was taken off the screen.
    let current = state;
    if (view === "gone") {
        if (!state.isGone) current = { ...state, isGone: true };
    } else if (state.isGone) {
        current = {
            listed: view,
            isGone: false,
            hasEnded: false,
            isLost: false,
            run: state.run + 1,
        };
    } else if (state.listed !== view) {
        current = { ...state, listed: view, hasEnded: false };
    }
    if (current !== state) setState(current);

    const isKept = current.isGone && current.listed === "terminal" && !current.isLost;
    const isWaiting = isKept && !current.hasEnded;
    useEffect(() => {
        if (!isWaiting) return undefined;
        const timer = setTimeout(
            () => setState((latest) => ({ ...latest, isLost: true })),
            EXIT_GRACE_MS,
        );
        return () => clearTimeout(timer);
    }, [isWaiting]);

    const onEnded = useCallback(() => setState((latest) => ({ ...latest, hasEnded: true })), []);
    return { view: isKept ? "terminal" : view, run: current.run, onEnded };
}
