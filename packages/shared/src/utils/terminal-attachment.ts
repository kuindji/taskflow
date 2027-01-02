import type {
    SessionHistoryResponse,
    SessionSnapshotResponse,
    TerminalGrid,
    TerminalGridEvent,
    TerminalOutputEvent,
} from "../types/ws";
import { createGridQueue, createSnapshotRequest, type ScheduleTimer } from "./terminal-catch-up";
import { assertCompatibleSnapshot, supplementalSnapshotSequence } from "./terminal-snapshot";

interface Chunk {
    data: string;
    sequence: number;
}
const RECENT_LIMIT = 128 * 1024;
const PENDING_LIMIT = 512 * 1024;
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 4000;

/** What a terminal shows once its process has ended. */
export function terminalExitLine(exitCode: number): string {
    return `\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`;
}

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
    schedule?: ScheduleTimer;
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
    let pendingBytes = 0;
    let consecutiveFailures = 0;
    let retryTimer: (() => void) | null = null;
    const exits: string[] = [];
    const grids = createGridQueue((grid) => deps.writer.setGrid(grid));
    const snapshots = createSnapshotRequest({
        request: () => deps.requestSnapshot(),
        isLive: () => deps.isLive(),
        isDisposed: () => disposed,
        isSuperseded: () => followUp,
        schedule: deps.schedule,
    });

    function clearPending(): void {
        pending = [];
        pendingBytes = 0;
    }

    function pushPending(chunk: Chunk): void {
        pending.push(chunk);
        pendingBytes += chunk.data.length;
        // Drop oldest pending chunks if memory exceeds PENDING_LIMIT while keeping
        // `highestReceived` intact so gap detection forces history/snapshot recovery.
        while (pendingBytes > PENDING_LIMIT && pending.length > 1) {
            const removed = pending.shift();
            if (removed) pendingBytes -= removed.data.length;
        }
    }

    function cancelRetryTimer(): void {
        retryTimer?.();
        retryTimer = null;
    }

    function scheduleAutoRetry(): void {
        if (disposed || active || retryTimer) return;
        if (consecutiveFailures <= 1) {
            void start().catch(() => undefined);
            return;
        }
        const delayMs = Math.min(RETRY_BASE_MS * 2 ** (consecutiveFailures - 2), RETRY_MAX_MS);
        const schedule =
            deps.schedule ??
            ((cb: () => void, ms: number) => {
                const timer = setTimeout(cb, ms);
                return () => clearTimeout(timer);
            });
        retryTimer = schedule(() => {
            retryTimer = null;
            if (!disposed && dirty && !active) {
                void start().catch(() => undefined);
            }
        }, delayMs);
    }

    function remember(chunk: Chunk): void {
        recent.push(chunk);
        recentBytes += chunk.data.length;
        while (recentBytes > RECENT_LIMIT && recent.length > 1) {
            const removed = recent.shift();
            if (removed) recentBytes -= removed.data.length;
        }
        if (!buffering) grids.forgetBefore(recent[0].sequence - 1);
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
        clearPending();
        exits.length = 0;
    }

    function forgetRecent(): void {
        grids.forget();
        recent.length = 0;
        recentBytes = 0;
    }

    async function replace(): Promise<void> {
        const shown = lastAccepted ?? 0;
        buffering = true;
        const merged = [
            ...new Map([...recent, ...pending].map((chunk) => [chunk.sequence, chunk])).values(),
        ];
        clearPending();
        for (const chunk of merged) pushPending(chunk);
        dirty = true;
        try {
            const response = await snapshots.run();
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
            if (replacement.grid) grids.apply(replacement.grid);
            // The history doesn't say its sizes. The latest one is the best guess.
            else grids.applyUpTo(sequence);
            deps.writer.write(replacement.data);
            let exitCount = 0;
            while (!disposed) {
                const bridge = catchUp(sequence);
                grids.applyUpTo(sequence);
                for (const chunk of bridge.chunks) {
                    deps.writer.write(chunk.data);
                    grids.applyUpTo(chunk.sequence);
                }
                sequence = bridge.sequence;
                if (pending.length > 0) {
                    const remaining: Chunk[] = [];
                    let remainingBytes = 0;
                    for (const chunk of pending) {
                        if (chunk.sequence > sequence) {
                            remaining.push(chunk);
                            remainingBytes += chunk.data.length;
                        }
                    }
                    pending = remaining;
                    pendingBytes = remainingBytes;
                }
                for (const marker of exits.slice(exitCount)) deps.writer.write(marker);
                exitCount = exits.length;
                await deps.writer.flush();
                if (disposed) return;
                lastAccepted = sequence;
                loaded = true;
                if (!catchUp(sequence).complete)
                    throw new Error("Terminal output remains discontinuous");
                const resized = grids.hasUnapplied();
                if (sequence < highestReceived || exitCount < exits.length || resized) continue;
                break;
            }
            highestReceived = Math.max(highestReceived, sequence);
            clearPending();
            consecutiveFailures = 0;
            cancelRetryTimer();
            dirty = false;
            buffering = false;
            deps.scrollToBottom();
        } finally {
            replaying = false;
        }
    }

    function start(): Promise<void> {
        if (disposed) return Promise.resolve();
        cancelRetryTimer();
        if (active) {
            followUp = true;
            snapshots.wake();
            return active;
        }
        const run = (async () => {
            do {
                followUp = false;
                try {
                    await replace();
                } catch (error) {
                    consecutiveFailures += 1;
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
        resync() {
            consecutiveFailures = 0;
            return start();
        },
        reconnect() {
            // The session may have been closed and restored since. Its new process uses
            // the same numbers, so what was received before must not fill any gap.
            consecutiveFailures = 0;
            forgetRecent();
            clearPending();
            highestReceived = lastAccepted ?? 0;
            grids.restart();
            return start();
        },
        receiveOutput(event) {
            if (disposed || event.sessionId !== deps.sessionId) return;
            if (lastAccepted !== null && event.sequence <= lastAccepted) return;
            highestReceived = Math.max(highestReceived, event.sequence);
            const chunk = { data: event.data, sequence: event.sequence };
            remember(chunk);
            if (buffering) {
                pushPending(chunk);
                if (dirty && !active) scheduleAutoRetry();
                return;
            }
            if (lastAccepted !== null && event.sequence !== lastAccepted + 1) {
                pushPending(chunk);
                scheduleAutoRetry();
                return;
            }
            deps.writer.write(event.data);
            lastAccepted = event.sequence;
        },
        receiveGrid(event) {
            if (disposed || event.sessionId !== deps.sessionId || !grids.add(event)) return;
            highestReceived = Math.max(highestReceived, event.sequence);
            const missed = lastAccepted !== null && event.sequence > lastAccepted;
            if (!buffering && !missed) grids.apply(event);
            else if ((!buffering || dirty) && !active) scheduleAutoRetry();
        },
        receiveExit(exitCode) {
            if (disposed) return;
            const data = terminalExitLine(exitCode);
            exits.push(data);
            if (!buffering) deps.writer.write(data);
        },
        forwardInput(data, send) {
            if (!disposed && !replaying) send(data);
        },
        dispose() {
            disposed = true;
            replaying = false;
            cancelRetryTimer();
            snapshots.wake();
            clearPending();
            forgetRecent();
            exits.length = 0;
        },
    };
}
