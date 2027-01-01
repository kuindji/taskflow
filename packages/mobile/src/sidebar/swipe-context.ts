import { createContext } from "react";

import { createSwipeGroup, type SwipeGroup } from "../lib/swipe-row";

/** The list whose rows close each other. */
export const SwipeGroupContext = createContext<SwipeGroup>(createSwipeGroup());

interface RowAction {
    label: string;
    /** Left out when not set. */
    run: (() => void) | undefined;
}

/** A row's swipe and long press actions for VoiceOver, on the row's own button. */
export function rowAccessibility(...actions: RowAction[]) {
    const available = actions.filter(({ run }) => run !== undefined);
    if (available.length === 0) return undefined;
    return {
        accessibilityActions: available.map(({ label }) => ({ name: label, label })),
        onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) =>
            available.find(({ label }) => label === event.nativeEvent.actionName)?.run?.(),
    };
}
