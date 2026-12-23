import type { TerminalGrid } from "@taskflow/shared";

/** Per terminal: its pane's own size and the shared grid. */
export interface TerminalSizing {
    setOwn(size: TerminalGrid): void;
    setShared(grid: TerminalGrid | null): void;
    own(): TerminalGrid | null;
    hasShared(): boolean;
    /** What xterm must be: the shared grid once known, else the own size. */
    draw(): TerminalGrid | null;
    /** The shared grid is smaller than the pane on either axis. */
    limited(): boolean;
    /** Calls `listener` after every change. */
    subscribe(listener: () => void): () => void;
}

export function isSameGrid(a: TerminalGrid | null, b: TerminalGrid | null): boolean {
    return a?.cols === b?.cols && a?.rows === b?.rows;
}

export function createTerminalSizing(): TerminalSizing {
    let own: TerminalGrid | null = null;
    let shared: TerminalGrid | null = null;
    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    return {
        setOwn(size) {
            if (isSameGrid(own, size)) return;
            own = size;
            notify();
        },
        setShared(grid) {
            if (isSameGrid(shared, grid)) return;
            shared = grid;
            notify();
        },
        own: () => own,
        hasShared: () => shared !== null,
        draw: () => shared ?? own,
        limited: () => Boolean(own && shared && (shared.cols < own.cols || shared.rows < own.rows)),
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
