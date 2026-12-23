import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

let reduceMotion = false;
let watching = false;
const listeners = new Set<() => void>();

function update(next: boolean): void {
    if (next === reduceMotion) return;
    reduceMotion = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    if (!watching) {
        watching = true;
        void AccessibilityInfo.isReduceMotionEnabled().then(update);
        AccessibilityInfo.addEventListener("reduceMotionChanged", update);
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** The system's Reduce Motion setting. */
export function useReduceMotion(): boolean {
    return useSyncExternalStore(subscribe, () => reduceMotion);
}
