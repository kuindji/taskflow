import { dlopen } from "bun:ffi";
import type { ProcessRow } from "./process-stopper";

/**
 * What a stop asks about processes, answered by the kernel without starting `ps`: on a
 * loaded machine starting it can take longer than a whole stop may.
 */
interface DarwinProcessTable {
    /** Start time in whole epoch seconds; null when the pid isn't running. */
    startTime(pid: number): number | null;
    /** Every live process, zombies left out. */
    processes(): ProcessRow[];
    /** How a process was started; null when it has exited or belongs to another user. */
    launch(pid: number): ProcessLaunch | null;
}

interface ProcessLaunch {
    argv: string[];
    /** `NAME=value` strings; empty when macOS hides them, as it does for Apple's own binaries. */
    env: string[];
}

// <sys/sysctl.h>
const CTL_KERN = 1;
const KERN_PROC = 14;
const KERN_PROC_ALL = 0;
const KERN_PROC_PID = 1;
const KERN_PROCARGS2 = 49;
/** The kernel's `ARG_MAX`: no process has more arguments and environment than this. */
const MAX_LAUNCH_BYTES = 1024 * 1024;

// `struct kinfo_proc`, the same on arm64 and x64.
const RECORD_BYTES = 648;
const START_SEC_OFFSET = 0;
const STATE_OFFSET = 36;
const PID_OFFSET = 40;
const PPID_OFFSET = 560;
const PGID_OFFSET = 564;
const STATE_ZOMBIE = 5;

/** Room for processes that start between asking for the size and reading. */
const SPARE_RECORDS = 128;
const READ_ATTEMPTS = 3;

function openSysctl() {
    return dlopen("/usr/lib/libSystem.B.dylib", {
        sysctl: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
    }).symbols.sysctl;
}

let sysctl: ReturnType<typeof openSysctl> | null = null;

/** The records for a query, or an error when the kernel's answer can't be used. */
function readRecords(query: number, argument: number): DataView[] {
    sysctl ??= openSysctl();
    const name = new Int32Array([CTL_KERN, KERN_PROC, query, argument]);
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
        const length = new BigUint64Array(1);
        if (sysctl(name, name.length, null, length, null, 0) !== 0) continue;
        const buffer = new Uint8Array(Number(length[0]) + SPARE_RECORDS * RECORD_BYTES);
        length[0] = BigInt(buffer.byteLength);
        // Fails when even the spare room wasn't enough.
        if (sysctl(name, name.length, buffer, length, null, 0) !== 0) continue;
        const bytes = Number(length[0]);
        if (bytes % RECORD_BYTES !== 0) break;
        return Array.from(
            { length: bytes / RECORD_BYTES },
            (_, index) => new DataView(buffer.buffer, index * RECORD_BYTES, RECORD_BYTES),
        );
    }
    throw new Error("Could not read the process table");
}

const startSec = (record: DataView) => Number(record.getBigInt64(START_SEC_OFFSET, true));
const pidOf = (record: DataView) => record.getInt32(PID_OFFSET, true);

/** The kernel's own strings for a process. Some of the first ones are gone once it has started. */
const KERNEL_STRING = /^(?:executable_path|pfz|stack_guard|malloc_entropy|ptr_munge)=/;

const decoder = new TextDecoder();
/** One buffer for every read: a scan asks about hundreds of processes. */
let launchBuffer: Uint8Array | null = null;

function readLaunch(pid: number): ProcessLaunch | null {
    sysctl ??= openSysctl();
    launchBuffer ??= new Uint8Array(MAX_LAUNCH_BYTES);
    const name = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]);
    const length = new BigUint64Array([BigInt(launchBuffer.byteLength)]);
    if (sysctl(name, name.length, launchBuffer, length, null, 0) !== 0) return null;
    const bytes = launchBuffer.subarray(0, Number(length[0]));
    if (bytes.byteLength < Int32Array.BYTES_PER_ELEMENT) return null;

    // An int32 argument count, the executable's path, padding, the arguments, the environment,
    // the kernel's strings.
    const argumentCount = new DataView(bytes.buffer).getInt32(0, true);
    let offset = Int32Array.BYTES_PER_ELEMENT;
    const readString = () => {
        const end = bytes.indexOf(0, offset);
        const stop = end === -1 ? bytes.length : end;
        const text = decoder.decode(bytes.subarray(offset, stop));
        offset = stop + 1;
        return text;
    };
    readString();
    while (offset < bytes.length && bytes[offset] === 0) offset += 1;
    const argv: string[] = [];
    while (argv.length < argumentCount && offset < bytes.length) argv.push(readString());
    const env: string[] = [];
    while (offset < bytes.length) {
        const entry = readString();
        // These follow an empty environment too.
        if (KERNEL_STRING.test(entry)) break;
        if (entry) env.push(entry);
    }
    return { argv, env };
}

const darwinProcessTable: DarwinProcessTable = {
    startTime(pid) {
        const [record] = readRecords(KERN_PROC_PID, pid);
        if (!record) return null;
        if (pidOf(record) !== pid) throw new Error("Could not read the process table");
        return startSec(record);
    },
    processes() {
        const rows = readRecords(KERN_PROC_ALL, 0)
            .filter((record) => record.getUint8(STATE_OFFSET) !== STATE_ZOMBIE)
            .map((record) => ({
                pid: pidOf(record),
                ppid: record.getInt32(PPID_OFFSET, true),
                pgid: record.getInt32(PGID_OFFSET, true),
                startedSec: startSec(record),
            }));
        // Without this process in it, the table is incomplete or its layout has changed.
        if (!rows.some((row) => row.pid === process.pid)) {
            throw new Error("Could not read the process table");
        }
        return rows;
    },
    launch: readLaunch,
};

export { darwinProcessTable };
export type { DarwinProcessTable, ProcessLaunch };
