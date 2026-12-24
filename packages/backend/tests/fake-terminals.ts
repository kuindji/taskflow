import type { TerminalGrid } from "@taskflow/shared";
import { PtyManager } from "../src/services/pty-manager";

/** A process of a PTY that only records. */
interface FakeProcess {
    command: string;
    /** Its size at the start, then each new one. */
    sizes: TerminalGrid[];
    written: string[];
    print(data: string): void;
    exit(code: number): void;
}

/** The real PTY manager over fake processes. */
export function createFakeTerminals() {
    const processes: FakeProcess[] = [];
    let spawnError: Error | null = null;
    const ptyManager = new PtyManager({
        openPty({ command, cols, rows, onData, onExit }) {
            if (spawnError) throw spawnError;
            const process: FakeProcess = {
                command,
                sizes: [{ cols, rows }],
                written: [],
                print: onData,
                exit: onExit,
            };
            processes.push(process);
            return {
                write: (data) => void process.written.push(data),
                resize: (c, r) => void process.sizes.push({ cols: c, rows: r }),
                kill: () => onExit(129),
            };
        },
    });
    return {
        ptyManager,
        /** Every process, in the order they started. */
        processes,
        failSpawn() {
            spawnError = new Error("no such command");
        },
    };
}
