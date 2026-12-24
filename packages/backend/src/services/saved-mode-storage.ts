import { isSavedSessionMode, type SavedSessionMode, type SessionType } from "@taskflow/shared";

interface ModeCarrier {
    sessionType: SessionType;
    sessionMode?: SavedSessionMode;
}

/** Why a request's mode can't be stored; null for a valid or absent one. */
function savedModeError(value: unknown): string | null {
    return value === undefined || isSavedSessionMode(value)
        ? null
        : `Unknown session mode: ${JSON.stringify(value)}`;
}

/** The mode in a request: `undefined` when the field is absent; throws on an unknown one. */
function parseSavedSessionMode(value: unknown): SavedSessionMode | undefined {
    if (value === undefined || isSavedSessionMode(value)) return value;
    throw new Error(savedModeError(value) ?? undefined);
}

/**
 * The item as it is stored. A client that predates session modes sends none, so the
 * stored one stays; a shell has no mode.
 */
function withStoredMode<T extends ModeCarrier>(item: T, stored?: ModeCarrier): T {
    const { sessionMode, ...rest } = item;
    const mode =
        item.sessionType === "shell"
            ? undefined
            : (parseSavedSessionMode(sessionMode) ?? stored?.sessionMode);
    return { ...rest, ...(mode && { sessionMode: mode }) } as T;
}

export { parseSavedSessionMode, savedModeError, withStoredMode };
