import { MSG } from "@taskflow/shared";

const DATA_DIR_CHANGING_MESSAGE =
    "Taskflow is changing its data folder and will restart. Try again afterwards.";

class DataDirChangingError extends Error {
    constructor(message = DATA_DIR_CHANGING_MESSAGE) {
        super(message);
        this.name = "DataDirChangingError";
    }
}

interface GateCloseOptions {
    /** What refused requests are told. */
    message?: string;
    /** Stay closed when the admitted work doesn't drain in time. */
    keepClosed?: boolean;
    /** Whoever closes it, for `isHeldBy`. */
    holder?: object;
    /** Ends the wait at once; the gate is then open again and the answer is false. */
    signal?: AbortSignal;
}

/** Admitted work and when it began (ISO). */
interface InFlightWork {
    label: string;
    since: string;
}

/**
 * Held while the data folder changes, from the busy check until the restart, and for the
 * last moments before a planned restart. Closing it refuses new work that could launch a
 * session or write to the data folder, then waits for the work already admitted to finish,
 * so nothing recreates a moved item halfway through the move.
 */
class DataDirGate {
    private closed = false;
    private refusal: string | undefined;
    private holder: object | undefined;
    /** In the order in which it began. */
    private readonly inFlight = new Set<InFlightWork>();
    private idleWaiters: (() => void)[] = [];

    get isClosed(): boolean {
        return this.closed;
    }

    /** Whether it is closed by the `close` that named this holder. */
    isHeldBy(holder: object): boolean {
        return this.closed && this.holder === holder;
    }

    /** Runs `work` counted as in flight; throws while the gate is closed. */
    run<T>(work: () => Promise<T>, label?: string): Promise<T> {
        if (this.closed) return Promise.reject(new DataDirChangingError(this.refusal));
        return this.counted(work(), label);
    }

    /** Like `run`, but a closed gate skips `work` and returns null. */
    tryRun<T>(work: () => Promise<T>, label?: string): Promise<T> | null {
        return this.closed ? null : this.counted(work(), label);
    }

    /**
     * Counts work that already-admitted work started and does not await (a
     * title or worktree set up in the background), even if the gate closed in
     * between: it belongs to a request the gate let through.
     */
    track<T>(work: Promise<T>, label?: string): Promise<T> {
        return this.counted(work, label);
    }

    oldestInFlight(): InFlightWork | null {
        for (const work of this.inFlight) return { ...work };
        return null;
    }

    /**
     * Closes the gate and waits for admitted work to drain. Returns false when it
     * does not drain within `timeoutMs`; the gate is then open again, unless
     * `keepClosed` is set.
     */
    async close(timeoutMs: number, options: GateCloseOptions = {}): Promise<boolean> {
        if (this.closed) throw new DataDirChangingError(this.refusal);
        const { signal } = options;
        if (signal?.aborted) return false;
        this.closed = true;
        this.refusal = options.message;
        const holder = options.holder ?? {};
        this.holder = holder;
        if (this.inFlight.size === 0) return true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onIdle: (() => void) | undefined;
        let onAbort: (() => void) | undefined;
        const drained = await Promise.race([
            new Promise<boolean>((resolve) => {
                onIdle = () => resolve(true);
                this.idleWaiters.push(onIdle);
            }),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), timeoutMs);
                onAbort = () => resolve(false);
                signal?.addEventListener("abort", onAbort, { once: true });
            }),
        ]);
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        this.idleWaiters = this.idleWaiters.filter((waiter) => waiter !== onIdle);
        if (signal?.aborted || (!drained && !options.keepClosed)) {
            // After an abort, the holder may have opened it already, and someone else closed it.
            if (this.isHeldBy(holder)) this.open();
            return false;
        }
        return drained;
    }

    open(): void {
        this.closed = false;
        this.refusal = undefined;
        this.holder = undefined;
    }

    private async counted<T>(work: Promise<T>, label = "Background work"): Promise<T> {
        const entry: InFlightWork = { label, since: new Date().toISOString() };
        this.inFlight.add(entry);
        try {
            return await work;
        } finally {
            this.inFlight.delete(entry);
            if (this.inFlight.size === 0) {
                const waiters = this.idleWaiters;
                this.idleWaiters = [];
                for (const waiter of waiters) waiter();
            }
        }
    }
}

/**
 * Requests the gate lets through while closed: settings live in the base
 * folder, not the data folder (the desktop app saves window state through them
 * on quit), the data folder change runs its own gating, and the restart routes
 * close the gate themselves. A usage limits read touches only those settings and
 * the agents' own folders, and can take longer than a change waits for running
 * requests. So can the scan for running servers, which writes nothing.
 */
const UNGATED_MESSAGES = new Set<string>([
    MSG.SETTINGS_GET,
    MSG.SETTINGS_UPDATE,
    MSG.SETTINGS_GET_DATA_DIR,
    MSG.SETTINGS_UPDATE_DATA_DIR,
    MSG.USAGE_LIMITS_GET,
    MSG.DEV_SERVER_LIST,
]);
const UNGATED_API_PATHS = new Set<string>([
    "/api/settings",
    "/api/usage-limits",
    "/api/system/shutdown",
    "/api/system/restart",
]);

function isUngatedMessage(type: string): boolean {
    return UNGATED_MESSAGES.has(type);
}

function isUngatedApiPath(path: string): boolean {
    return UNGATED_API_PATHS.has(path);
}

export { DataDirGate, DataDirChangingError, isUngatedMessage, isUngatedApiPath };
