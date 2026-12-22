/** Whether a persisted SDK transcript holds a real turn, not only session-level records. */
export function hasPriorSdkTurns(records: readonly string[]): boolean {
    for (const line of records) {
        try {
            const parsed = JSON.parse(line) as {
                event?: {
                    type?: unknown;
                    turnId?: unknown;
                    item?: { turnId?: unknown };
                };
            };
            const event = parsed?.event;
            const eventType = event?.type;
            if (eventType === "turn.started" || eventType === "turn.completed") {
                return true;
            }
            if (eventType === "item.upsert") {
                const itemTurnId = event?.item?.turnId;
                if (
                    typeof itemTurnId === "string" &&
                    itemTurnId.length > 0 &&
                    itemTurnId !== "session"
                ) {
                    return true;
                }
            }
            if (eventType === "item.delta") {
                const deltaTurnId = event?.turnId;
                if (
                    typeof deltaTurnId === "string" &&
                    deltaTurnId.length > 0 &&
                    deltaTurnId !== "session"
                ) {
                    return true;
                }
            }
        } catch {
            // Ignore malformed line; replay parser handles corruption separately.
        }
    }
    return false;
}
