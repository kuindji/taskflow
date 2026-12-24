import type { SessionSnapshotResponse, TerminalGrid, TerminalGridEvent } from "../types/ws";

/** How often a live terminal's snapshot is asked for again before its history is used. */
const SNAPSHOT_RETRIES = 3;
const SNAPSHOT_RETRY_MS = 1000;

export type ScheduleTimer = (callback: () => void, ms: number) => () => void;

type NumberedGrid = TerminalGrid & { revision: number };

interface GridQueue {
    /** Keeps a size change for the output it came after. False when a newer size is shown. */
    add(event: TerminalGridEvent): boolean;
    apply(grid: NumberedGrid): void;
    /** Applies the size changes that came before the output after `sequence`. */
    applyUpTo(sequence: number): void;
    hasUnapplied(): boolean;
    /** Drops what no output after `sequence` can need again. */
    forgetBefore(sequence: number): void;
    forget(): void;
    /** Another process or backend counts its sizes from the start. */
    restart(): void;
}

/** Size changes that a snapshot taken before them would need again, oldest first. */
export function createGridQueue(show: (grid: TerminalGrid) => void): GridQueue {
    let grids: TerminalGridEvent[] = [];
    let revision = 0;
    const apply = (grid: NumberedGrid) => {
        revision = grid.revision;
        show({ cols: grid.cols, rows: grid.rows });
    };
    return {
        add(event) {
            if (event.revision <= revision) return false;
            // Between two outputs only the last size matters.
            if (grids.at(-1)?.sequence === event.sequence) grids.pop();
            grids.push(event);
            return true;
        },
        apply,
        applyUpTo(sequence) {
            for (const event of grids)
                if (event.revision > revision && event.sequence <= sequence) apply(event);
        },
        hasUnapplied: () => grids.some((grid) => grid.revision > revision),
        forgetBefore(sequence) {
            grids = grids.filter((grid) => grid.sequence >= sequence);
        },
        forget() {
            grids = [];
        },
        restart() {
            grids = [];
            revision = 0;
        },
    };
}

interface SnapshotRequest {
    /** `null` when it couldn't be fetched. Throws when another recovery is requested meanwhile. */
    run(): Promise<SessionSnapshotResponse | null>;
    /** Ends a wait early: the terminal is gone, or another recovery is requested. */
    wake(): void;
}

export function createSnapshotRequest(deps: {
    request(): Promise<SessionSnapshotResponse>;
    /** The session has a live PTY, so an empty snapshot only means that it isn't ready yet. */
    isLive(): boolean;
    isDisposed(): boolean;
    isSuperseded(): boolean;
    schedule?: ScheduleTimer;
}): SnapshotRequest {
    let wake: (() => void) | null = null;
    const schedule: ScheduleTimer =
        deps.schedule ??
        ((callback, ms) => {
            const timer = setTimeout(callback, ms);
            return () => clearTimeout(timer);
        });

    function wait(ms: number): Promise<void> {
        return new Promise((resolve) => {
            const cancel = schedule(() => {
                wake = null;
                resolve();
            }, ms);
            wake = () => {
                wake = null;
                cancel();
                resolve();
            };
        });
    }

    return {
        async run() {
            for (let retries = 0; ; retries++) {
                const response = await deps.request().catch(() => null);
                if (deps.isDisposed() || !response || response.snapshot !== null) return response;
                // The history has no sizes, so it is only right for a terminal that isn't running.
                if (retries === SNAPSHOT_RETRIES || !deps.isLive()) return response;
                if (!deps.isSuperseded()) await wait(SNAPSHOT_RETRY_MS);
                if (deps.isDisposed()) return null;
                if (deps.isSuperseded()) throw new Error("Another recovery was requested");
            }
        },
        wake: () => wake?.(),
    };
}
