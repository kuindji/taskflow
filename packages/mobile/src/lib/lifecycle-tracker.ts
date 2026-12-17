import type { LifecycleSignal } from "@taskflow/mobile-core";
import { wakeupOnActive } from "./app-state-wakeups";

/** React Native's `AppStateStatus`, kept local so this file stays free of `react-native`. */
export type AppStateName = "active" | "background" | "inactive" | "unknown" | "extension";

export interface LifecycleTracker {
    /** Feeds one `AppState` change; returns the signal to emit, if any. */
    onAppState(state: AppStateName): LifecycleSignal | null;
}

export function createLifecycleTracker(now: () => number): LifecycleTracker {
    let backgroundedAt: number | null = null;
    return {
        onAppState(state) {
            if (state === "background") {
                if (backgroundedAt !== null) return null;
                backgroundedAt = now();
                return "background";
            }
            if (state === "active") {
                const signal = wakeupOnActive(backgroundedAt, now());
                backgroundedAt = null;
                return signal;
            }
            return null;
        },
    };
}
