export interface OutputActions {
    expandLocal: boolean;
    fetchFull: boolean;
    note: string | null;
}

/**
 * What a command row offers for its output. A finished command whose output the wire cut can load
 * the rest; a running one can't (the store ignores detail loads for active items), so it says so.
 */
export function outputActions(
    item: { status: string; outputTruncated?: boolean },
    localLineCount: number,
    shownLines: number,
): OutputActions {
    const expandLocal = localLineCount > shownLines;
    const running = item.status === "running";
    const truncated = item.outputTruncated === true;
    return {
        expandLocal,
        fetchFull: truncated && !running,
        note: truncated && running ? "Full output once the command finishes" : null,
    };
}
