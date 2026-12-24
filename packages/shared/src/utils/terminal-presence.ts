import type { TerminalAttachResponse, TerminalGrid } from "../types/ws";
import { MSG } from "../constants";
import { isUnsupportedRequest } from "./unsupported-request";

export interface TerminalPresence {
    /** The size that fits here, or `null` while the terminal is mounted but not visible. */
    show(size: TerminalGrid | null): Promise<void>;
    /** A size arrived for the terminal, so its process runs. */
    noteGrid(): void;
    noteExit(): void;
    /** Whether the terminal is known to have a running process. Never on an older backend. */
    isLive(): boolean;
    leave(): void;
}

/** Tells the backend that this client has a terminal open, and at which size it shows it. */
export function createTerminalPresence(deps: {
    attach(size: TerminalGrid | null): Promise<TerminalAttachResponse>;
    detach(): void;
    /** For a backend that doesn't know `attach`. */
    resize(size: TerminalGrid): void;
    /** The shared grid, or `null` when there is none: no process, or an older backend. */
    onGrid(grid: TerminalGrid | null): void;
}): TerminalPresence {
    let latest = 0;
    let isLive = false;
    let isSupported = true;
    let hasLeft = false;
    return {
        async show(size) {
            const call = ++latest;
            const isCurrent = () => call === latest && !hasLeft;
            try {
                const { grid } = await deps.attach(size);
                isSupported = true;
                if (!isCurrent()) return;
                isLive = grid !== null;
                deps.onGrid(grid);
            } catch (error) {
                // Without a connection the terminal is attached again once there is one.
                if (!isUnsupportedRequest(error, MSG.TERMINAL_ATTACH)) return;
                isSupported = false;
                if (!isCurrent()) return;
                isLive = false;
                deps.onGrid(null);
                if (size) deps.resize(size);
            }
        },
        noteGrid() {
            isLive = true;
        },
        noteExit() {
            isLive = false;
        },
        isLive: () => isLive && !hasLeft,
        leave() {
            if (hasLeft) return;
            hasLeft = true;
            if (isSupported) deps.detach();
        },
    };
}
