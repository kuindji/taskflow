import { FORCE_STOP_AFTER_MS } from "@taskflow/session-ui/core";

/** The stop control only; Send is a separate button. */
export type ComposerMode = "none" | "interrupt" | "interrupting" | "force-stop" | "stopping";

export interface ComposerStopState {
    interruptedTurnKey: string | null;
    interruptedAt: number | null;
    forceSentTurnKey: string | null;
}

export const NO_STOP: ComposerStopState = {
    interruptedTurnKey: null,
    interruptedAt: null,
    forceSentTurnKey: null,
};

/** Stop state only counts for the turn it was made for: a new turn key reads as "interrupt" again. */
export function composerMode(
    turnKey: string | null,
    stop: ComposerStopState,
    now: number,
): ComposerMode {
    if (turnKey === null) return "none";
    if (stop.forceSentTurnKey === turnKey) return "stopping";
    if (stop.interruptedTurnKey !== turnKey || stop.interruptedAt === null) return "interrupt";
    return now - stop.interruptedAt >= FORCE_STOP_AFTER_MS ? "force-stop" : "interrupting";
}
