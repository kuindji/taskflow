import type { TerminalGrid } from "@taskflow/shared";

const MAX_CELLS = 1000;

export function isTerminalGrid({ cols, rows }: TerminalGrid): boolean {
    return [cols, rows].every(
        (cells) => Number.isInteger(cells) && cells >= 1 && cells <= MAX_CELLS,
    );
}

/** For a size that came from a client. */
export function assertTerminalGrid(grid: TerminalGrid): void {
    if (!isTerminalGrid(grid)) throw new Error("Invalid terminal size");
}
