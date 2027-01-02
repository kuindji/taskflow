import { randomUUID } from "crypto";
import type { Terminal } from "bun";
import { Terminal as HeadlessTerminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { TERMINAL_SCROLLBACK, KittyKeyboardStack } from "@taskflow/shared";
import type {
    MouseEncoding,
    SessionSnapshotResponse,
    TerminalGrid,
    TerminalGridEvent,
    ThemeColors,
} from "@taskflow/shared";
import { buildShellPath } from "./shell-path";
import { isWindows } from "./platform";
import { WindowsPtySession } from "./pty-session-win";
import { createQueryResponder, type QueryResponder } from "./terminal-queries";

interface SpawnOptions {
    command: string;
    args: string[];
    cwd: string;
    /** `grid` is the size the data was printed at. */
    onData: (data: string, sequence: number, grid: TerminalGrid) => void;
    /** `closed`: the process ended because `close` was called, not by itself. */
    onExit: (exitCode: number, closed: boolean) => void;
    cols?: number;
    rows?: number;
    env?: Record<string, string>;
    /**
     * Text to type into the PTY once it accepts pastes and startup output goes
     * quiet — for agents with no CLI flag for an initial prompt (kimi). Sent as
     * a bracketed paste followed by Enter.
     */
    initialInput?: string;
    /** What a resumed terminal shows above the output of its new process. */
    initialOutput?: string;
    /** Sequence offset retained across resumed PTY attempts. */
    startSequence?: number;
}

/** The size of a process that nobody asked a size for. */
export const DEFAULT_GRID: TerminalGrid = { cols: 80, rows: 24 };
const MAX_SCROLLBACK = 50_000;
const BATCH_MAX_SIZE = 128 * 1024; // 128KB — smaller batches are easier for the frontend to time-budget
const BATCH_CEILING_MS = 50; // Force-flush safety ceiling during sustained bursts
const INITIAL_INPUT_QUIET_MS = 500; // inject after this much output silence
const INITIAL_INPUT_MAX_WAIT_MS = 10_000; // inject without silence after this long
const INITIAL_INPUT_LAST_RESORT_MS = 60_000; // inject even if pastes were never switched on
const INITIAL_INPUT_SUBMIT_DELAY_MS = 50; // gap between paste and Enter

/**
 * Batches PTY output chunks to reduce WebSocket message frequency.
 *
 * Uses setImmediate for low-latency coalescing: data arriving in the same
 * I/O cycle is merged before the next event-loop turn.  A secondary
 * setTimeout ceiling (50 ms) guarantees a flush even when data arrives
 * continuously without pause.
 */
class DataBatcher {
    private buffer = "";
    private immediateHandle: ReturnType<typeof setImmediate> | null = null;
    private ceilingTimer: ReturnType<typeof setTimeout> | null = null;
    private onFlush: (data: string) => void;

    constructor(onFlush: (data: string) => void) {
        this.onFlush = onFlush;
    }

    add(data: string): void {
        this.buffer += data;
        if (this.buffer.length >= BATCH_MAX_SIZE) {
            this.flush();
            return;
        }
        if (this.immediateHandle === null) {
            this.immediateHandle = setImmediate(() => this.flush());
        }
        if (this.ceilingTimer === null) {
            this.ceilingTimer = setTimeout(() => this.flush(), BATCH_CEILING_MS);
        }
    }

    flush(): void {
        if (this.immediateHandle !== null) {
            clearImmediate(this.immediateHandle);
            this.immediateHandle = null;
        }
        if (this.ceilingTimer !== null) {
            clearTimeout(this.ceilingTimer);
            this.ceilingTimer = null;
        }
        if (this.buffer.length > 0) {
            const data = this.buffer;
            this.buffer = "";
            this.onFlush(data);
        }
    }

    dispose(): void {
        if (this.immediateHandle !== null) {
            clearImmediate(this.immediateHandle);
            this.immediateHandle = null;
        }
        if (this.ceilingTimer !== null) {
            clearTimeout(this.ceilingTimer);
            this.ceilingTimer = null;
        }
        this.buffer = "";
    }
}

interface PtyHandle {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(): void;
}

interface OpenPtyOptions {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    cols: number;
    rows: number;
    onData: (data: string) => void;
    onExit: (exitCode: number) => void;
}

function openPty(options: OpenPtyOptions): PtyHandle {
    if (isWindows()) return new WindowsPtySession(options);
    const { command, args, cwd, env, cols, rows, onData, onExit } = options;
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const proc = Bun.spawn([command, ...args], {
        cwd,
        env,
        terminal: {
            rows,
            cols,
            data: (_term: Terminal, data: Uint8Array) => {
                onData(decoder.decode(data, { stream: true }));
            },
        },
    });
    const terminal = (proc as unknown as { terminal?: Terminal }).terminal ?? null;
    void proc.exited.then(onExit).catch((err: unknown) => {
        console.error("[pty] Exit cleanup failed:", err);
    });
    return {
        write: (d: string) => terminal?.write(d),
        resize: (c: number, r: number) => terminal?.resize(c, r),
        // Hang up the terminal first, as closing a terminal window does:
        // an interactive shell ignores the SIGTERM that follows.
        kill: () => {
            terminal?.close();
            proc.kill();
        },
    };
}

type RevisedGrid = TerminalGrid & { revision: number };

interface Session {
    pty: PtyHandle;
    /** The PTY's size. */
    grid: RevisedGrid;
    /** The size of the headless terminal, which follows once older output is parsed. */
    parsedGrid: RevisedGrid;
    /** Passes on output that is still waiting to be batched. */
    flush: () => void;
    /** Flushes remaining output and stops the batcher permanently. */
    disposeBatcher: () => void;
    queries: QueryResponder;
    scrollback: string[];
    lastSequence: number;
    /**
     * The highest sequence the headless terminal has finished parsing.
     * `headless.write` parses on a later tick, so this trails `lastSequence`
     * and is what a snapshot of the terminal's state actually covers.
     */
    parsedSequence: number;
    parsedListeners: Set<() => void>;
    /**
     * True while a restored session's log is still being parsed. Nothing of it
     * is on the grid yet, so a snapshot taken now would serialize a blank screen
     * and there is no replay a client could rebuild it from — the log lives only
     * in the scrollback that `SESSION_HISTORY` serves.
     */
    restorePending: boolean;
    headless: HeadlessTerminal;
    serializer: SerializeAddon;
    /** Kitty keyboard protocol state the child pushed; SerializeAddon does not carry it. */
    kitty: KittyKeyboardStack;
    /** DEC private mouse encoding mode, which SerializeAddon does not carry. */
    mouseEncoding: MouseEncoding;
    /** Cancels a pending initial-input injection; set only when spawned with initialInput. */
    cancelInitialInput?: () => void;
    /** Settles once the process is gone and `onExit` has returned. */
    exited: Promise<void>;
}

interface ScrollbackSnapshot {
    data: string;
    lastSequence: number;
}

export class PtyManager {
    private sessions = new Map<string, Session>();
    /** Closed processes that have not exited yet. */
    private readonly closing = new Map<string, number>();
    /** The last size of each session, so that its next process goes on counting. */
    private readonly lastGrids = new Map<string, RevisedGrid>();

    constructor(
        private readonly deps: {
            write?: (terminal: HeadlessTerminal, data: string, done: () => void) => void;
            timeout?: (callback: () => void, ms: number) => () => void;
            log?: (message: string, sessionId: string) => void;
            /** Everything `write` sends to a session. */
            onInput?: (id: string, data: string) => void;
            openPty?: (options: OpenPtyOptions) => PtyHandle;
            now?: () => number;
        } = {},
    ) {}

    private parse(terminal: HeadlessTerminal, data: string, done: () => void): void {
        if (this.deps.write) this.deps.write(terminal, data, done);
        else terminal.write(data, done);
    }

    spawn(options: SpawnOptions & { id?: string }): string {
        const id = options.id ?? randomUUID();
        const { CLAUDECODE: _a, CLAUDE_CODE_ENTRYPOINT: _b, ...cleanEnv } = process.env;
        const { cols = DEFAULT_GRID.cols, rows = DEFAULT_GRID.rows } = options;
        const grid = { cols, rows, revision: (this.lastGrids.get(id)?.revision ?? 0) + 1 };
        this.lastGrids.set(id, grid);

        const scrollback: string[] = [];
        let scrollbackLen = 0;
        let lastSequence = options.startSequence ?? 0;
        const startSequence = lastSequence;
        let parsedSequence = lastSequence;
        let restorePending = false;
        let sessionEntry: Session | null = null;

        const parsedListeners = new Set<() => void>();
        const markParsed = (sequence: number) => {
            parsedSequence = sequence;
            if (sessionEntry) sessionEntry.parsedSequence = sequence;
            for (const listener of parsedListeners) listener();
        };

        const headless = new HeadlessTerminal({
            cols,
            rows,
            scrollback: TERMINAL_SCROLLBACK,
            allowProposedApi: true,
        });
        const serializer = new SerializeAddon();
        headless.loadAddon(serializer);

        // The kitty keyboard protocol stack lives outside xterm's model, so a
        // client attaching later cannot recover it from the serialized screen.
        // Track it here and report it alongside the snapshot. Registered before
        // any output is written so a restored session re-derives its state.
        const kitty = new KittyKeyboardStack();
        let mouseEncoding: MouseEncoding = "x10";
        headless.parser.registerCsiHandler({ prefix: ">", final: "u" }, (params) => {
            const first = params[0];
            kitty.push(typeof first === "number" ? first : 0);
            return false;
        });
        headless.parser.registerCsiHandler({ prefix: "<", final: "u" }, (params) => {
            const first = params[0];
            kitty.pop(typeof first === "number" ? first : 1);
            return false;
        });

        const mouseEncodingModes: Readonly<Record<number, MouseEncoding | undefined>> = {
            1005: "utf8",
            1006: "sgr",
            1015: "urxvt",
            1016: "sgr-pixels",
        };
        const trackMouseEncoding =
            (set: boolean) =>
            (params: (number | number[])[]): boolean => {
                for (const param of params) {
                    if (typeof param !== "number") continue;
                    const encoding = mouseEncodingModes[param];
                    if (encoding === undefined) continue;
                    if (set) mouseEncoding = encoding;
                    else if (mouseEncoding === encoding) mouseEncoding = "x10";
                }
                if (sessionEntry) sessionEntry.mouseEncoding = mouseEncoding;
                return false;
            };
        headless.parser.registerCsiHandler({ prefix: "?", final: "h" }, trackMouseEncoding(true));
        headless.parser.registerCsiHandler({ prefix: "?", final: "l" }, trackMouseEncoding(false));
        headless.parser.registerEscHandler({ final: "c" }, () => {
            mouseEncoding = "x10";
            if (sessionEntry) sessionEntry.mouseEncoding = mouseEncoding;
            return false;
        });

        const queries = createQueryResponder(headless, {
            write: (data) => sessionEntry?.pty.write(data),
            isRestoring: () => restorePending,
            now: this.deps.now ?? Date.now,
        });

        if (options.initialOutput) {
            const retained = options.initialOutput.slice(-MAX_SCROLLBACK);
            scrollback.push(retained);
            scrollbackLen = retained.length;
            // Nothing of the restored log is on the grid until this completes,
            // so the session starts out covering no sequence at all and has no
            // snapshot worth serving.
            parsedSequence = 0;
            restorePending = true;
            // All of it: cut at a limit, it could begin inside a control sequence.
            this.parse(headless, options.initialOutput, () => {
                restorePending = false;
                if (sessionEntry) sessionEntry.restorePending = false;
                markParsed(startSequence);
            });
        }

        const initialInput = options.initialInput;
        let injected = initialInput === undefined;
        let quietTimer: ReturnType<typeof setTimeout> | null = null;
        let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
        let submitTimer: ReturnType<typeof setTimeout> | null = null;

        const cancelInjection = () => {
            if (quietTimer) clearTimeout(quietTimer);
            if (maxWaitTimer) clearTimeout(maxWaitTimer);
            if (submitTimer) clearTimeout(submitTimer);
            quietTimer = maxWaitTimer = submitTimer = null;
        };

        const inject = () => {
            if (injected) return;
            injected = true;
            cancelInjection();
            const session = this.sessions.get(id);
            if (!session || initialInput === undefined) return;
            session.pty.write(`\x1b[200~${initialInput}\x1b[201~`);
            submitTimer = setTimeout(() => {
                this.sessions.get(id)?.pty.write("\r");
            }, INITIAL_INPUT_SUBMIT_DELAY_MS);
        };

        // Silence alone is not enough: Kimi prints a query, loads without a word, and drops
        // what is typed until it has switched pastes on. ConPTY may keep that switch to itself.
        const acceptsPaste = () => isWindows() || headless.modes.bracketedPasteMode;

        const scheduleQuietInject = () => {
            if (injected) return;
            if (quietTimer) clearTimeout(quietTimer);
            quietTimer = acceptsPaste() ? setTimeout(inject, INITIAL_INPUT_QUIET_MS) : null;
        };

        const injectOverdue = () => {
            if (acceptsPaste()) inject();
            else {
                const left = INITIAL_INPUT_LAST_RESORT_MS - INITIAL_INPUT_MAX_WAIT_MS;
                maxWaitTimer = setTimeout(inject, left);
            }
        };

        let closedByClose = false;
        const batcher = new DataBatcher((batchedData) => {
            if (closedByClose) return;
            // Not quiet, and what it says about pastes is only known once it is parsed.
            if (quietTimer) clearTimeout(quietTimer);
            lastSequence += 1;
            if (sessionEntry) sessionEntry.lastSequence = lastSequence;
            scrollback.push(batchedData);
            scrollbackLen += batchedData.length;
            while (scrollbackLen > MAX_SCROLLBACK && scrollback.length > 1) {
                const removed = scrollback.shift();
                if (removed) scrollbackLen -= removed.length;
            }
            const sequence = lastSequence;
            this.parse(headless, batchedData, () => {
                markParsed(sequence);
                scheduleQuietInject();
            });
            const printedAt = sessionEntry?.grid ?? grid;
            options.onData(batchedData, sequence, { cols: printedAt.cols, rows: printedAt.rows });
        });

        const env: Record<string, string> = {
            ...cleanEnv,
            PATH: buildShellPath(),
            TERM: "xterm-256color",
            TERM_PROGRAM: "xterm-256color",
            COLORTERM: "truecolor",
            ...(isWindows()
                ? {}
                : {
                      LANG: cleanEnv.LANG || "en_US.UTF-8",
                      LC_ALL: cleanEnv.LC_ALL || "en_US.UTF-8",
                  }),
            ...options.env,
        };

        let markExited!: () => void;
        const exited = new Promise<void>((resolve) => {
            markExited = resolve;
        });
        const cleanup = (exitCode: number) => {
            injected = true;
            cancelInjection();
            batcher.flush();
            batcher.dispose();
            // After `close` the id may already belong to a new process.
            const closed = this.sessions.get(id) !== sessionEntry;
            if (!closed) {
                serializer.dispose();
                headless.dispose();
                this.sessions.delete(id);
                for (const listener of [...parsedListeners]) listener();
            }
            try {
                options.onExit(exitCode, closed);
            } finally {
                markExited();
            }
        };

        let pty: PtyHandle;
        try {
            pty = (this.deps.openPty ?? openPty)({
                command: options.command,
                args: options.args,
                cwd: options.cwd,
                env,
                cols,
                rows,
                onData: (data) => batcher.add(data),
                onExit: cleanup,
            });
        } catch (err) {
            injected = true;
            cancelInjection();
            batcher.dispose();
            serializer.dispose();
            headless.dispose();
            throw err;
        }

        sessionEntry = {
            pty,
            grid,
            parsedGrid: grid,
            flush: () => batcher.flush(),
            disposeBatcher: () => {
                batcher.flush();
                closedByClose = true;
                batcher.dispose();
            },
            queries,
            scrollback,
            lastSequence,
            parsedSequence,
            parsedListeners,
            restorePending,
            headless,
            serializer,
            kitty,
            mouseEncoding,
            exited,
            ...(initialInput !== undefined && {
                cancelInitialInput: () => {
                    injected = true;
                    cancelInjection();
                },
            }),
        };

        this.sessions.set(id, sessionEntry);

        if (!injected) {
            maxWaitTimer = setTimeout(injectOverdue, INITIAL_INPUT_MAX_WAIT_MS);
        }
        return id;
    }

    write(id: string, data: string): void {
        const session = this.sessions.get(id);
        if (!session) throw new Error(`Session not found: ${id}`);
        this.deps.onInput?.(id, data);
        session.pty.write(data);
    }

    /** Input from a client. `trusted`: never treated as an automatic reply. */
    writeFromClient(id: string, data: string, trusted: boolean): void {
        const session = this.sessions.get(id);
        const accepted = trusted || !session ? data : session.queries.filterInput(data);
        if (accepted) this.write(id, accepted);
    }

    /**
     * From now until the process ends, its queries are answered here and not by clients.
     * Call again to change the colours.
     */
    answerQueries(id: string, colors: ThemeColors | null): void {
        this.sessions.get(id)?.queries.answer(colors);
    }

    getGrid(id: string): RevisedGrid | null {
        return this.sessions.get(id)?.grid ?? null;
    }

    /** The size as clients are told about it: what applies after the output so far. */
    getGridEvent(id: string): TerminalGridEvent | null {
        const session = this.sessions.get(id);
        if (!session) return null;
        return { sessionId: id, ...session.grid, sequence: session.lastSequence };
    }

    /** Returns the sequence of the last output at the old size. */
    resize(id: string, { cols, rows }: TerminalGrid): number | null {
        const session = this.sessions.get(id);
        if (!session) return null;
        session.flush();
        const grid = { cols, rows, revision: session.grid.revision + 1 };
        session.grid = grid;
        this.lastGrids.set(id, grid);
        session.pty.resize(cols, rows);
        // Behind the output that is still waiting to be parsed.
        this.parse(session.headless, "", () => {
            if (this.sessions.get(id) !== session) return;
            session.headless.resize(cols, rows);
            session.parsedGrid = grid;
            for (const listener of session.parsedListeners) listener();
        });
        return session.lastSequence;
    }

    close(id: string): void {
        const session = this.sessions.get(id);
        if (session) {
            session.cancelInitialInput?.();
            // Flush any buffered bytes before disposing so shutdown's
            // drainSessionOutput() preserves the final output, then stop the
            // batcher so no late timer writes into the disposed terminal.
            session.disposeBatcher();
            session.serializer.dispose();
            session.headless.dispose();
            this.trackClosing(id, session.exited);
            session.pty.kill();
            this.sessions.delete(id);
            for (const listener of [...session.parsedListeners]) listener();
        }
    }

    private trackClosing(id: string, exited: Promise<void>): void {
        this.closing.set(id, (this.closing.get(id) ?? 0) + 1);
        void exited.then(() => {
            const left = (this.closing.get(id) ?? 0) - 1;
            if (left > 0) this.closing.set(id, left);
            else this.closing.delete(id);
        });
    }

    /** Whether a closed process of this session is still running. */
    isExiting(id: string): boolean {
        return this.closing.has(id);
    }

    closeAll(): void {
        for (const [id] of this.sessions) {
            this.close(id);
        }
    }

    async getSnapshot(
        id: string,
        options: { scrollback?: number } = {},
    ): Promise<SessionSnapshotResponse> {
        const session = this.sessions.get(id);
        const unavailable: SessionSnapshotResponse = {
            snapshot: null,
            lastSequence: 0,
            cursorHidden: false,
            kittyStack: [],
            mouseEncoding: "x10",
        };
        if (!session || session.restorePending) return unavailable;
        const target = session.lastSequence;
        const { revision } = session.grid;
        const isCaughtUp = () =>
            session.parsedSequence >= target && session.parsedGrid.revision >= revision;
        if (!isCaughtUp()) {
            const caughtUp = await new Promise<boolean>((resolve) => {
                let cancel = () => {};
                const finish = (ready: boolean) => {
                    session.parsedListeners.delete(check);
                    cancel();
                    resolve(ready);
                };
                const check = () => {
                    if (this.sessions.get(id) !== session) {
                        finish(false);
                        return;
                    }
                    if (isCaughtUp()) finish(true);
                };
                session.parsedListeners.add(check);
                const timeout =
                    this.deps.timeout ??
                    ((callback: () => void, ms: number) => {
                        const timer = setTimeout(callback, ms);
                        return () => clearTimeout(timer);
                    });
                cancel = timeout(() => finish(false), 2000);
            });
            if (!caughtUp) {
                (this.deps.log ?? console.warn)("snapshot returned before parser caught up", id);
                return unavailable;
            }
            if (this.sessions.get(id) !== session) return unavailable;
        }
        // Access internal API: SerializeAddon v0.13.0 doesn't serialize DECTCEM
        // (cursor visibility), so we read it from the headless terminal's core.
        const core = (
            session.headless as unknown as { _core: { coreService: { isCursorHidden: boolean } } }
        )._core;
        const cursorHidden = core?.coreService?.isCursorHidden ?? false;
        return {
            snapshot: session.serializer.serialize({ scrollback: options.scrollback }),
            // Everything below is read off the headless terminal, so the
            // sequence reported has to be the one it has caught up to. Claiming
            // the issued sequence would make a client discard the replay of a
            // batch this state does not include yet.
            lastSequence: session.parsedSequence,
            cursorHidden,
            kittyStack: session.kitty.toArray(),
            mouseEncoding: session.mouseEncoding,
            grid: session.parsedGrid,
        };
    }

    getScrollback(id: string): ScrollbackSnapshot {
        const session = this.sessions.get(id);
        if (!session) return { data: "", lastSequence: 0 };
        return {
            data: session.scrollback.join(""),
            lastSequence: session.lastSequence,
        };
    }

    list(): string[] {
        return Array.from(this.sessions.keys());
    }

    has(id: string): boolean {
        return this.sessions.has(id);
    }
}
