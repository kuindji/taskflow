import { useEffect, useSyncExternalStore } from "react";

import { composerMode, type ComposerMode } from "../lib/composer-state";
import { useSessionUi } from "./session-ui-store";

let nowMs = Date.now();
let activeConsumers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function emitTick(): void {
    nowMs = Date.now();
    for (const listener of listeners) listener();
}

function subscribeClock(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getClockSnapshot(): number {
    return nowMs;
}

function acquireClock(): () => void {
    activeConsumers += 1;
    if (timer === null) {
        timer = setInterval(emitTick, 1000);
    }
    return () => {
        activeConsumers = Math.max(0, activeConsumers - 1);
        if (activeConsumers === 0 && timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    };
}

/** Forces an immediate clock read (e.g. right before opening the session action menu). */
export function refreshStopClock(): void {
    emitTick();
}

/**
 * Resolves the current turn's stop escalation state (`interrupt` → `interrupting` → `force-stop` →
 * `stopping`) using one shared 1-second timer across `Composer` and `SessionMenuButton`.
 */
export function useSessionStopMode(
    sessionKey: string | null,
    turnKey: string | null,
): ComposerMode {
    const stop = useSessionUi(sessionKey ?? "", (ui) => ui.stop);
    const now = useSyncExternalStore(subscribeClock, getClockSnapshot);
    const mode = composerMode(turnKey, stop, now);

    useEffect(() => {
        if (mode !== "interrupting") return undefined;
        return acquireClock();
    }, [mode]);

    return mode;
}
