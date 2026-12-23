import { ConnectionLostError } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    createTerminalAttachment,
    MSG,
    terminalExitLine,
    type SessionExitedEvent,
    type SessionInputPayload,
    type SessionSnapshotPayload,
    type SessionSnapshotResponse,
    type TerminalAttachPayload,
    type TerminalAttachResponse,
    type TerminalDetachPayload,
    type TerminalGrid,
    type TerminalGridEvent,
    type TerminalOutputEvent,
    type TerminalResyncEvent,
    type ThemeColors,
    type WsEvent,
} from "@taskflow/shared";

import { encodeTerminalPaste } from "../lib/terminal-input";
import type { TerminalViewHandle } from "../native/terminal-view";

/** The desktop's 50,000 lines are too much for a mobile connection. */
const SCROLLBACK_LINES = 2000;
/** How often a screen that doesn't fit the output around it is loaded from scratch. */
const MAX_RESTARTS = 3;

export type TerminalStatus = "loading" | "live" | "reconnecting" | "ended" | "failed";

export interface TerminalController {
    /** On screen, not covered, app not in the background. False detaches. */
    setShown(shown: boolean): void;
    /**
     * The ready epoch while the connection can be used, else 0. A socket alone isn't enough:
     * requests are refused until the handshake is done.
     */
    setConnection(readyEpoch: number): void;
    /** What fits on this device, from the native view. */
    setSize(size: TerminalGrid): void;
    input(data: string): void;
    /** One paste. Input that comes after it waits for it. */
    paste(text: string | Promise<string>): void;
    /** The colours changed: tell the backend. */
    setColors(colors: ThemeColors): void;
    retry(): void;
    dispose(): void;
}

/** One attach: a new process or connection never shares any state with the one before. */
interface Run {
    attachment: ReturnType<typeof createTerminalAttachment>;
    /** The screen is in, so typing makes sense. */
    isLive: boolean;
    /** The last operation given to the view, which takes them in order. */
    written: Promise<void>;
    /** Input behind a paste that isn't ready yet. */
    input: Promise<void> | null;
    /** Why the last screen couldn't be used. */
    problem: { kind: "empty" | "gap" } | { kind: "error"; error: unknown };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Runs one terminal in a native view: attaching, loading, output, input and what can go wrong. */
export function createTerminalController(deps: {
    sessionId: string;
    transport: SdkTransport;
    colors: ThemeColors;
    view: Pick<TerminalViewHandle, "writeOutput" | "setGrid" | "isBracketedPaste">;
    /** `error` says why it `failed`, when that is known. */
    onStatus(status: TerminalStatus, error?: string): void;
    schedule?: Parameters<typeof createTerminalAttachment>[0]["schedule"];
}): TerminalController {
    const { sessionId, transport, view } = deps;
    let colors = deps.colors;
    let status: TerminalStatus = "loading";
    let isShown = false;
    let epoch: number | null = null;
    let size: TerminalGrid | null = null;
    let run: Run | null = null;
    let restarts = 0;
    /** The backend counts this device's size until it is told otherwise or the socket closes. */
    let isAttached = false;
    /** It failed, or waits for another connection: something has to change before another attempt. */
    let isBlocked = false;
    let hasEnded = false;
    let isDisposed = false;

    function setStatus(next: TerminalStatus, error?: string): void {
        if (status === next && error === undefined) return;
        status = next;
        deps.onStatus(next, error);
    }

    function attach(): Promise<TerminalAttachResponse> {
        isAttached = true;
        const payload: TerminalAttachPayload = { sessionId, ...size, colors };
        return transport.sendRequest<TerminalAttachResponse>(MSG.TERMINAL_ATTACH, payload);
    }

    /** Also without a usable connection: a socket being checked after a wake may still work. */
    function detach(): void {
        if (!isAttached) return;
        isAttached = false;
        const payload: TerminalDetachPayload = { sessionId };
        transport.sendRequest(MSG.TERMINAL_DETACH, payload).catch(() => undefined);
    }

    function stop(): void {
        run?.attachment.dispose();
        run = null;
    }

    function fail(error: unknown): void {
        stop();
        isBlocked = true;
        if (error instanceof ConnectionLostError) {
            setStatus("reconnecting");
            return;
        }
        detach();
        setStatus("failed", error === null ? undefined : errorMessage(error));
    }

    /** The attachment can't go on with the screen it got. */
    function giveUp(current: Run): void {
        if (run !== current) return;
        const { problem } = current;
        if (problem.kind === "gap" && restarts < MAX_RESTARTS) {
            restarts += 1;
            stop();
            start();
            return;
        }
        fail(problem.kind === "error" ? problem.error : null);
    }

    async function requestSnapshot(current: Run): Promise<SessionSnapshotResponse> {
        const payload: SessionSnapshotPayload = { sessionId, scrollback: SCROLLBACK_LINES };
        try {
            const response = await transport.sendRequest<SessionSnapshotResponse>(
                MSG.SESSION_SNAPSHOT,
                payload,
            );
            current.problem = { kind: response.snapshot === null ? "empty" : "gap" };
            return response;
        } catch (error) {
            current.problem = { kind: "error", error };
            throw error;
        }
    }

    function createRun(): Run {
        let isReset = false;
        const track = (operation: Promise<void>): void => {
            current.written = operation.catch((error: unknown) => {
                if (run === current) fail(error);
            });
        };
        const current: Run = {
            isLive: false,
            written: Promise.resolve(),
            input: null,
            problem: { kind: "empty" },
            attachment: createTerminalAttachment({
                sessionId,
                requestSnapshot: () => requestSnapshot(current),
                // Live output can't go on below a rendered log, so there is only the screen.
                requestHistory: () => {
                    giveUp(current);
                    return Promise.reject(new Error("The terminal's screen can't be used"));
                },
                writer: {
                    write: (data) => {
                        track(view.writeOutput(data, isReset));
                        isReset = false;
                    },
                    setGrid: (grid) => track(view.setGrid(grid)),
                    flush: () => current.written,
                },
                // The next write replaces the screen, so the old one stays until then.
                reset: () => {
                    isReset = true;
                },
                scrollToBottom: () => undefined,
                isLive: () => true,
                schedule: deps.schedule,
            }),
        };
        return current;
    }

    async function load(current: Run, reload: () => Promise<void>): Promise<void> {
        try {
            await reload();
        } catch {
            giveUp(current);
            return;
        }
        if (run !== current) return;
        current.isLive = true;
        restarts = 0;
        setStatus("live");
    }

    /** Attaches and loads the screen, once everything that takes is there. */
    function start(): void {
        if (run || isDisposed || hasEnded || isBlocked || !isShown || !epoch || !size) return;
        const current = createRun();
        run = current;
        if (status !== "reconnecting") setStatus("loading");
        attach().catch((error: unknown) => {
            if (run === current && !current.isLive) fail(error);
        });
        void load(current, () => current.attachment.ensureLoaded());
    }

    /** The size or the colours changed. A lost answer doesn't matter: the next attach has them. */
    function update(): void {
        if (run) attach().catch(() => undefined);
        else start();
    }

    function send(data: string): void {
        const payload: SessionInputPayload = { sessionId, data };
        transport.sendRequest(MSG.SESSION_INPUT, payload).catch(() => undefined);
    }

    function end(exitCode: number): void {
        stop();
        detach();
        hasEnded = true;
        view.writeOutput(terminalExitLine(exitCode), false).catch(() => undefined);
        setStatus("ended");
    }

    const unsubscribe = transport.subscribeEvents((event: WsEvent) => {
        if (isDisposed || hasEnded) return;
        switch (event.type) {
            case MSG.TERMINAL_OUTPUT:
                run?.attachment.receiveOutput(event.payload as TerminalOutputEvent);
                return;
            case MSG.TERMINAL_GRID:
                run?.attachment.receiveGrid(event.payload as TerminalGridEvent);
                return;
            case MSG.TERMINAL_RESYNC: {
                const { sessionIds } = event.payload as TerminalResyncEvent;
                const current = run;
                if (current && sessionIds.includes(sessionId)) {
                    void load(current, () => current.attachment.resync());
                }
                return;
            }
            case MSG.SESSION_EXITED: {
                const exited = event.payload as SessionExitedEvent;
                if (exited.sessionId === sessionId) end(exited.exitCode);
            }
        }
    });

    return {
        setShown(next) {
            if (isShown === next || isDisposed) return;
            isShown = next;
            if (hasEnded) return;
            if (!next) {
                stop();
                detach();
                return;
            }
            isBlocked = false;
            restarts = 0;
            setStatus(epoch === 0 ? "reconnecting" : "loading");
            start();
        },
        setConnection(next) {
            if (epoch === next || isDisposed) return;
            epoch = next;
            if (hasEnded) return;
            stop();
            isBlocked = false;
            restarts = 0;
            if (next === 0) setStatus("reconnecting");
            else start();
        },
        setSize(next) {
            if (size && size.cols === next.cols && size.rows === next.rows) return;
            size = next;
            update();
        },
        setColors(next) {
            if (colors === next) return;
            colors = next;
            update();
        },
        input(data) {
            const current = run;
            if (!current?.isLive) return;
            if (!current.input) {
                send(data);
                return;
            }
            current.input = current.input.then(() => {
                if (run === current) send(data);
            });
        },
        paste(text) {
            const current = run;
            if (!current?.isLive) return;
            const ready = Promise.resolve(text).catch(() => "");
            const paste = async (): Promise<void> => {
                const value = await ready;
                if (value === "") return;
                try {
                    const isBracketed = await view.isBracketedPaste();
                    if (run === current) send(encodeTerminalPaste(value, isBracketed));
                } catch {
                    // Without the mode, a multi-line text could be submitted line by line.
                }
            };
            current.input = (current.input ?? Promise.resolve()).then(paste);
        },
        retry() {
            if (status !== "failed") return;
            isBlocked = false;
            restarts = 0;
            setStatus("loading");
            start();
        },
        dispose() {
            if (isDisposed) return;
            stop();
            detach();
            isDisposed = true;
            unsubscribe();
        },
    };
}
