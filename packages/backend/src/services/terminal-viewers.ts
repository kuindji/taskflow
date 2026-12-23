import { MSG } from "@taskflow/shared";
import type { TerminalGrid, ThemeColors, WsEvent } from "@taskflow/shared";
import type { ClientContext } from "../ws/router";
import type { PtyManager } from "./pty-manager";
import { isThemeColors } from "./terminal-queries";

export interface TerminalViewerClient {
    clientId: string;
    mobile: boolean;
}

interface TerminalViewersDeps {
    /** `null`: no live PTY. */
    gridOf(sessionId: string): TerminalGrid | null;
    /** Resizes the PTY and tells the clients. Called only when the grid changes. */
    applyGrid(sessionId: string, grid: TerminalGrid): void;
    /** A phone attached, or the colours to answer with changed. */
    applyAnswering(sessionId: string, colors: ThemeColors | null): void;
    now?(): number;
    schedule?(callback: () => void, ms: number): () => void;
}

export interface TerminalViewers {
    attach(
        client: TerminalViewerClient,
        sessionId: string,
        size: TerminalGrid | null,
    ): TerminalGrid | null;
    detach(clientId: string, sessionId: string): void;
    /** TERMINAL_RESIZE of a client that doesn't know `attach`. */
    legacyResize(sessionId: string, size: TerminalGrid): void;
    /** The colours a client draws with; kept until it disconnects. */
    setColors(clientId: string, colors: ThemeColors): void;
    /** The grid a process would start with now. Changes nothing. */
    startGrid(sessionId: string, requested: Partial<TerminalGrid>): Partial<TerminalGrid>;
    /** Just before a process starts: attaches a phone that asked for it. */
    starting(sessionId: string, caller?: TerminalViewerClient): void;
    /** The process runs: applies who answers, and the shared grid if it changed since `startGrid`. */
    started(sessionId: string): void;
    /** The process ended or couldn't start: phones have to attach again to see the next one. */
    ended(sessionId: string): void;
    /** Any message from a phone. */
    noteActivity(clientId: string): void;
    disconnect(clientId: string): void;
    /** The session is no longer a phone's to see. */
    evictPhones(sessionId: string): void;
    /** Whether the client gets this terminal's output. A silent phone still does. */
    isAttached(clientId: string, sessionId: string): boolean;
}

interface Viewer {
    mobile: boolean;
    size: TerminalGrid | null;
    /** Ends an attachment that came from starting the terminal, not from showing it. */
    cancelTrial?: () => void;
}

interface TerminalEntry {
    /** By client, the one that attached last at the end. */
    viewers: Map<string, Viewer>;
    /** What older desktops asked for last. */
    legacySize: TerminalGrid | null;
    /** The last colours known, so that they outlive the client they came from. */
    colors: ThemeColors | null;
    /** The colours the backend answers with, as JSON. `null` while clients answer. */
    answering: string | null;
}

interface Phone {
    lastSeen: number;
    silent: boolean;
    cancelCheck: () => void;
}

/** A phone sends a heartbeat every 15 seconds, so this means that it lost its connection. */
export const PHONE_SILENCE_MS = 35_000;
const MAX_CELLS = 1000;

function assertSize({ cols, rows }: TerminalGrid): void {
    for (const cells of [cols, rows]) {
        if (!Number.isInteger(cells) || cells < 1 || cells > MAX_CELLS) {
            throw new Error("Invalid terminal size");
        }
    }
}

/** Tracks who shows each terminal, which decides its size and who answers its queries. */
export function createTerminalViewers(deps: TerminalViewersDeps): TerminalViewers {
    const now = deps.now ?? Date.now;
    const schedule =
        deps.schedule ??
        ((callback: () => void, ms: number) => {
            const timer = setTimeout(callback, ms);
            return () => clearTimeout(timer);
        });
    const terminals = new Map<string, TerminalEntry>();
    const phones = new Map<string, Phone>();
    const clientColors = new Map<string, ThemeColors>();

    function entryOf(sessionId: string): TerminalEntry {
        let entry = terminals.get(sessionId);
        if (!entry) {
            entry = { viewers: new Map(), legacySize: null, colors: null, answering: null };
            terminals.set(sessionId, entry);
        }
        return entry;
    }

    function isPresent(clientId: string, viewer: Viewer): boolean {
        return !viewer.mobile || phones.get(clientId)?.silent === false;
    }

    /** The smallest of all sizes, or `null` when nobody has one. */
    function sharedSize(entry: TerminalEntry | undefined): TerminalGrid | null {
        const sizes: TerminalGrid[] = [];
        for (const [clientId, viewer] of entry?.viewers ?? []) {
            if (viewer.size && isPresent(clientId, viewer)) sizes.push(viewer.size);
        }
        if (sizes.length === 0) return null;
        return {
            cols: Math.min(...sizes.map((size) => size.cols)),
            rows: Math.min(...sizes.map((size) => size.rows)),
        };
    }

    function updateAnswering(sessionId: string, entry: TerminalEntry): void {
        let desktopColors: ThemeColors | undefined;
        let phoneColors: ThemeColors | undefined;
        let hasPhone = false;
        for (const [clientId, viewer] of entry.viewers) {
            if (!isPresent(clientId, viewer)) continue;
            const colors = clientColors.get(clientId);
            if (viewer.mobile) {
                hasPhone = true;
                phoneColors = colors ?? phoneColors;
            } else {
                desktopColors = colors ?? desktopColors;
            }
        }
        entry.colors = phoneColors ?? desktopColors ?? entry.colors;
        if (entry.answering === null && !hasPhone) return;
        const answering = JSON.stringify(entry.colors);
        if (answering === entry.answering) return;
        entry.answering = answering;
        deps.applyAnswering(sessionId, entry.colors);
    }

    /** Applies whatever a change of viewers means for a running process. */
    function refresh(sessionId: string): void {
        const entry = terminals.get(sessionId);
        if (!entry) return;
        const grid = deps.gridOf(sessionId);
        if (!grid) {
            if (entry.viewers.size === 0) terminals.delete(sessionId);
            return;
        }
        // First, because apps ask their questions when the size changes.
        updateAnswering(sessionId, entry);
        const target = sharedSize(entry) ?? entry.legacySize;
        if (target && (target.cols !== grid.cols || target.rows !== grid.rows)) {
            deps.applyGrid(sessionId, target);
        }
    }

    function sessionsOf(clientId: string): string[] {
        return [...terminals].filter(([, { viewers }]) => viewers.has(clientId)).map(([id]) => id);
    }

    function watchSilence(clientId: string, phone: Phone): void {
        phone.cancelCheck();
        phone.cancelCheck = schedule(
            () => {
                if (now() - phone.lastSeen < PHONE_SILENCE_MS) {
                    watchSilence(clientId, phone);
                    return;
                }
                phone.silent = true;
                for (const sessionId of sessionsOf(clientId)) refresh(sessionId);
            },
            phone.lastSeen + PHONE_SILENCE_MS - now(),
        );
    }

    function notePhone(clientId: string): void {
        if (!phones.has(clientId)) {
            phones.set(clientId, { lastSeen: 0, silent: true, cancelCheck: () => {} });
        }
        noteActivity(clientId);
    }

    function noteActivity(clientId: string): void {
        const phone = phones.get(clientId);
        if (!phone) return;
        phone.lastSeen = now();
        if (!phone.silent) return;
        phone.silent = false;
        watchSilence(clientId, phone);
        for (const sessionId of sessionsOf(clientId)) refresh(sessionId);
    }

    function remove(entry: TerminalEntry, clientId: string): void {
        const viewer = entry.viewers.get(clientId);
        if (!viewer) return;
        viewer.cancelTrial?.();
        entry.viewers.delete(clientId);
        if (viewer.mobile && sessionsOf(clientId).length === 0) {
            phones.get(clientId)?.cancelCheck();
            phones.delete(clientId);
        }
    }

    function detach(clientId: string, sessionId: string): void {
        const entry = terminals.get(sessionId);
        if (!entry?.viewers.has(clientId)) return;
        remove(entry, clientId);
        refresh(sessionId);
    }

    function removePhones(entry: TerminalEntry): void {
        for (const [clientId, viewer] of [...entry.viewers]) {
            if (viewer.mobile) remove(entry, clientId);
        }
    }

    return {
        attach({ clientId, mobile }, sessionId, size) {
            if (size) assertSize(size);
            const { viewers } = entryOf(sessionId);
            viewers.get(clientId)?.cancelTrial?.();
            viewers.set(clientId, {
                mobile,
                size: size && { cols: size.cols, rows: size.rows },
            });
            if (mobile) notePhone(clientId);
            refresh(sessionId);
            return deps.gridOf(sessionId);
        },
        detach,
        legacyResize(sessionId, size) {
            assertSize(size);
            if (!deps.gridOf(sessionId)) return;
            entryOf(sessionId).legacySize = { cols: size.cols, rows: size.rows };
            refresh(sessionId);
        },
        setColors(clientId, colors) {
            if (!isThemeColors(colors)) throw new Error("Invalid terminal colors");
            clientColors.set(clientId, colors);
            for (const sessionId of sessionsOf(clientId)) refresh(sessionId);
        },
        startGrid(sessionId, requested) {
            return sharedSize(terminals.get(sessionId)) ?? requested;
        },
        starting(sessionId, caller) {
            if (!caller?.mobile) return;
            const { clientId } = caller;
            const entry = entryOf(sessionId);
            if (!entry.viewers.has(clientId)) {
                entry.viewers.set(clientId, {
                    mobile: true,
                    size: null,
                    cancelTrial: schedule(() => detach(clientId, sessionId), PHONE_SILENCE_MS),
                });
            }
            notePhone(clientId);
        },
        started: refresh,
        ended(sessionId) {
            const entry = terminals.get(sessionId);
            if (!entry) return;
            removePhones(entry);
            entry.legacySize = null;
            entry.answering = null;
            if (entry.viewers.size === 0) terminals.delete(sessionId);
        },
        noteActivity,
        disconnect(clientId) {
            for (const sessionId of sessionsOf(clientId)) detach(clientId, sessionId);
            clientColors.delete(clientId);
        },
        evictPhones(sessionId) {
            const entry = terminals.get(sessionId);
            if (!entry) return;
            removePhones(entry);
            refresh(sessionId);
        },
        isAttached: (clientId, sessionId) =>
            terminals.get(sessionId)?.viewers.has(clientId) ?? false,
    };
}

export function viewerClientOf({ clientId, principal }: ClientContext): TerminalViewerClient {
    return { clientId, mobile: principal === "mobile" };
}

/** The viewers of the manager's terminals. The clients are told about each new size. */
export function createPtyViewers(
    ptyManager: Pick<PtyManager, "answerQueries" | "getGrid" | "getGridEvent" | "resize">,
    broadcast: (event: WsEvent) => void,
): TerminalViewers {
    function announce(sessionId: string): void {
        const payload = ptyManager.getGridEvent(sessionId);
        if (payload) broadcast({ type: MSG.TERMINAL_GRID, payload });
    }
    const viewers = createTerminalViewers({
        gridOf(sessionId) {
            const grid = ptyManager.getGrid(sessionId);
            return grid && { cols: grid.cols, rows: grid.rows };
        },
        applyGrid(sessionId, grid) {
            ptyManager.resize(sessionId, grid);
            announce(sessionId);
        },
        applyAnswering: (sessionId, colors) => ptyManager.answerQueries(sessionId, colors),
    });
    return {
        ...viewers,
        started(sessionId) {
            // Clients that waited for the process, or saw an earlier one, don't know its size.
            announce(sessionId);
            viewers.started(sessionId);
        },
    };
}
