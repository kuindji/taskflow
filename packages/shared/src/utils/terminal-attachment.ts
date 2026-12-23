import type {
    SessionHistoryResponse,
    SessionSnapshotResponse,
    TerminalGrid,
    TerminalGridEvent,
    TerminalOutputEvent,
} from "../types/ws";
import { assertCompatibleSnapshot, supplementalSnapshotSequence } from "./terminal-snapshot";

interface Chunk {
    data: string;
    sequence: number;
}
const RECENT_LIMIT = 128 * 1024;
/** How often a live terminal's snapshot is asked for again before its history is used. */
const SNAPSHOT_RETRIES = 3;
const SNAPSHOT_RETRY_MS = 1000;

export function createTerminalAttachment(deps: {
    sessionId: string;
    requestSnapshot(): Promise<SessionSnapshotResponse>;
    requestHistory(): Promise<SessionHistoryResponse>;
    writer: {
        write(data: string): void;
        setGrid(grid: TerminalGrid): void;
        flush(): Promise<void>;
    };
    reset(): void;
    scrollToBottom(): void;
    /** The session has a live PTY, so an empty snapshot only means that it isn't ready yet. */
    isLive(): boolean;
    schedule?(callback: () => void, ms: number): () => void;
}): {
    ensureLoaded(): Promise<void>;
    resync(): Promise<void>;
    /** Resync after a lost connection. */
    reconnect(): Promise<void>;
    receiveOutput(event: TerminalOutputEvent): void;
    receiveGrid(event: TerminalGridEvent): void;
    receiveExit(exitCode: number): void;
    forwardInput(data: string, send: (data: string) => void): void;
    dispose(): void;
} {
    let loaded = false;
    let buffering = true;
    let replaying = false;
    let disposed = false;
    let dirty = false;
    let active: Promise<void> | null = null;
    let followUp = false;
    let lastAccepted: number | null = null;
    let highestReceived = 0;
    let recentBytes = 0;
    const recent: Chunk[] = [];
    let pending: Chunk[] = [];
    const exits: string[] = [];
    /** Size changes that a snapshot taken before them would need again, oldest first. */
    let grids: TerminalGridEvent[] = [];
    let revision = 0;
    let wake: (() => void) | null = null;

    const schedule =
        deps.schedule ??
        ((callback: () => void, ms: number) => {
            const timer = setTimeout(callback, ms);
            return () => clearTimeout(timer);
        });

    /** Ends early when the attachment is disposed or another recovery is requested. */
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

    function rememberGrid(event: TerminalGridEvent): void {
        const last = grids.at(-1);
        // Between two outputs only the last size matters.
        if (last?.sequence === event.sequence) grids.pop();
        grids.push(event);
    }

    /** Draws the size changes that came before the output after `sequence`. */
    function applyGrids(sequence: number): void {
        for (const event of grids) {
            if (event.revision <= revision || event.sequence > sequence) continue;
            applyGrid(event);
        }
    }

    function applyGrid(grid: TerminalGrid & { revision: number }): void {
        revision = grid.revision;
        deps.writer.setGrid({ cols: grid.cols, rows: grid.rows });
    }

    function remember(chunk: Chunk): void {
        recent.push(chunk);
        recentBytes += chunk.data.length;
        while (recentBytes > RECENT_LIMIT && recent.length > 1) {
            const removed = recent.shift();
            if (removed) recentBytes -= removed.data.length;
        }
        const oldest = recent[0].sequence;
        if (!buffering) grids = grids.filter((grid) => grid.sequence >= oldest - 1);
    }

    function catchUp(sequence: number): { chunks: Chunk[]; sequence: number; complete: boolean } {
        const numbered = new Map(pending.map((chunk) => [chunk.sequence, chunk]));
        const chunks: Chunk[] = [];
        for (const chunk of [...numbered.values()].sort((a, b) => a.sequence - b.sequence)) {
            if (chunk.sequence <= sequence) continue;
            if (chunk.sequence !== sequence + 1) break;
            chunks.push(chunk);
            sequence = chunk.sequence;
        }
        return { chunks, sequence, complete: sequence >= highestReceived };
    }

    /** Start over: the session runs a new process, which numbers its output from the start. */
    function forgetProcess(): void {
        lastAccepted = null;
        highestReceived = 0;
        forgetRecent();
        pending = [];
        exits.length = 0;
    }

    function forgetRecent(): void {
        grids = [];
        recent.length = 0;
        recentBytes = 0;
    }

    /** `null` when it couldn't be fetched. */
    async function requestSnapshot(): Promise<SessionSnapshotResponse | null> {
        for (let retries = 0; ; retries++) {
            const response = await deps.requestSnapshot().catch(() => null);
            if (disposed || !response || response.snapshot !== null) return response;
            // The history has no sizes, so it is only right for a terminal that isn't running.
            if (retries === SNAPSHOT_RETRIES || !deps.isLive()) return response;
            if (!followUp) await wait(SNAPSHOT_RETRY_MS);
            if (disposed) return null;
            if (followUp) throw new Error("Another recovery was requested");
        }
    }

    async function replace(): Promise<void> {
        const shown = lastAccepted ?? 0;
        buffering = true;
        pending = [
            ...new Map([...recent, ...pending].map((chunk) => [chunk.sequence, chunk])).values(),
        ];
        dirty = true;
        try {
            const response = await requestSnapshot();
            if (disposed) return;
            if (response !== null) assertCompatibleSnapshot(response);
            let usedHistory = false;
            let replacement: {
                data: string;
                lastSequence: number;
                grid?: TerminalGrid & { revision: number };
            } | null =
                response?.snapshot != null
                    ? {
                          grid: response.grid,
                          data: response.snapshot + supplementalSnapshotSequence(response),
                          lastSequence: response.lastSequence,
                      }
                    : null;
            async function history(): Promise<void> {
                const result = await deps.requestHistory();
                if (!disposed) replacement = result;
                usedHistory = true;
            }
            if (!replacement || !catchUp(replacement.lastSequence).complete) await history();
            if (disposed || !replacement) return;
            if (!catchUp(replacement.lastSequence).complete) {
                // The history of one process never ends before what was shown of it.
                if (replacement.lastSequence < shown) {
                    forgetProcess();
                    return await replace();
                }
                throw new Error("Terminal history does not cover the output gap");
            }
            replaying = true;
            await deps.writer.flush();
            if (disposed) return;
            // Output can arrive while the old writer is draining. Validate again
            // before touching the good screen, using queued history if necessary.
            if (!catchUp(replacement.lastSequence).complete && !usedHistory) await history();
            if (disposed || !replacement) return;
            if (!catchUp(replacement.lastSequence).complete)
                throw new Error("Terminal history does not cover the output gap");
            deps.reset();
            let sequence = replacement.lastSequence;
            if (replacement.grid) applyGrid(replacement.grid);
            // The history doesn't say its sizes. The latest one is the best guess.
            else applyGrids(sequence);
            deps.writer.write(replacement.data);
            let exitCount = 0;
            while (!disposed) {
                const bridge = catchUp(sequence);
                applyGrids(sequence);
                for (const chunk of bridge.chunks) {
                    deps.writer.write(chunk.data);
                    applyGrids(chunk.sequence);
                }
                sequence = bridge.sequence;
                for (const marker of exits.slice(exitCount)) deps.writer.write(marker);
                exitCount = exits.length;
                await deps.writer.flush();
                if (disposed) return;
                lastAccepted = sequence;
                loaded = true;
                if (!catchUp(sequence).complete)
                    throw new Error("Terminal output remains discontinuous");
                const resized = grids.some((grid) => grid.revision > revision);
                if (sequence < highestReceived || exitCount < exits.length || resized) continue;
                break;
            }
            highestReceived = Math.max(highestReceived, sequence);
            pending = [];
            dirty = false;
            buffering = false;
            deps.scrollToBottom();
        } finally {
            replaying = false;
        }
    }

    function start(): Promise<void> {
        if (disposed) return Promise.resolve();
        if (active) {
            followUp = true;
            wake?.();
            return active;
        }
        const run = (async () => {
            do {
                followUp = false;
                try {
                    await replace();
                } catch (error) {
                    // A recovery requested meanwhile still deserves its own attempt.
                    if (!followUp || disposed) throw error;
                }
            } while (followUp && !disposed);
        })();
        active = run.finally(() => {
            active = null;
        });
        return active;
    }

    return {
        ensureLoaded() {
            return loaded ? Promise.resolve() : (active ?? start());
        },
        resync: start,
        reconnect() {
            // The session may have been closed and restored since. Its new process uses
            // the same numbers, so what was received before must not fill any gap.
            forgetRecent();
            pending = [];
            highestReceived = lastAccepted ?? 0;
            revision = 0;
            return start();
        },
        receiveOutput(event) {
            if (disposed || event.sessionId !== deps.sessionId) return;
            if (lastAccepted !== null && event.sequence <= lastAccepted) return;
            highestReceived = Math.max(highestReceived, event.sequence);
            const chunk = { data: event.data, sequence: event.sequence };
            remember(chunk);
            if (buffering) {
                pending.push(chunk);
                if (dirty && !active) void start().catch(() => undefined);
                return;
            }
            if (lastAccepted !== null && event.sequence !== lastAccepted + 1) {
                pending.push(chunk);
                void start().catch(() => undefined);
                return;
            }
            deps.writer.write(event.data);
            lastAccepted = event.sequence;
        },
        receiveGrid(event) {
            if (disposed || event.sessionId !== deps.sessionId || event.revision <= revision)
                return;
            highestReceived = Math.max(highestReceived, event.sequence);
            rememberGrid(event);
            const missed = lastAccepted !== null && event.sequence > lastAccepted;
            if (!buffering && !missed) applyGrid(event);
            else if ((!buffering || dirty) && !active) void start().catch(() => undefined);
        },
        receiveExit(exitCode) {
            if (disposed) return;
            const data = `\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`;
            exits.push(data);
            if (!buffering) deps.writer.write(data);
        },
        forwardInput(data, send) {
            if (!disposed && !replaying) send(data);
        },
        dispose() {
            disposed = true;
            replaying = false;
            wake?.();
            pending = [];
            forgetRecent();
            exits.length = 0;
        },
    };
}
