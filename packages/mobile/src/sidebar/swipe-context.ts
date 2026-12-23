import { createContext } from "react";

import { createSwipeGroup, type SwipeGroup } from "../lib/swipe-row";

/** The list whose rows close each other. */
export const SwipeGroupContext = createContext<SwipeGroup>(createSwipeGroup());

/** The same action for VoiceOver, on the row's own button. */
export function swipeAccessibility(label: string, onAction: (() => void) | undefined) {
    if (!onAction) return undefined;
    return {
        accessibilityActions: [{ name: "swipe-action", label }],
        onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => {
            if (event.nativeEvent.actionName === "swipe-action") onAction();
        },
    };
}
