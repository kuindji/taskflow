import { useEffect } from "react";
import { AppState } from "react-native";

import type { TerminalController } from "./terminal-controller";

/**
 * Tells the controller whether the owner can see the terminal. `inactive` (Control Center, a
 * system prompt) counts as seeing it. The background is told in the event itself: an effect could
 * run after the app was suspended, and the terminal would keep this device's size everywhere.
 */
export function useTerminalShown(controller: TerminalController | null, isVisible: boolean): void {
    useEffect(() => {
        if (!controller) return undefined;
        const apply = (state: typeof AppState.currentState) =>
            controller.setShown(isVisible && state !== "background");
        apply(AppState.currentState);
        const subscription = AppState.addEventListener("change", apply);
        return () => subscription.remove();
    }, [controller, isVisible]);
}
