import { runCommand, type CommandRunner } from "./process-stopper";

// lsof closes every descriptor it could have inherited, which is slow under a high limit.
const LSOF = ["/bin/sh", "-c", 'ulimit -n 256 2>/dev/null; exec /usr/sbin/lsof "$@"', "lsof"];

/**
 * The names lsof prints per process. It exits with 1 both for an error and for a pid without a
 * match, so `controlPid`, which always has one, is asked about too: without it in the output the
 * answer can't be used.
 */
async function readNames(
    pids: number[],
    selection: string[],
    run: CommandRunner,
    controlPid: number,
    failure: string,
): Promise<Map<number, string[]>> {
    if (pids.length === 0) return new Map();
    const asked = new Set([...pids, controlPid]);
    const { exitCode, stdout } = await run([
        ...LSOF,
        "-nP",
        "-a",
        "-p",
        [...asked].join(","),
        ...selection,
        "-Fpn",
    ]);
    const names = new Map<number, string[]>();
    let current: string[] = [];
    for (const line of stdout.split("\n")) {
        if (line.startsWith("p")) {
            current = [];
            names.set(Number(line.slice(1)), current);
        } else if (line.startsWith("n")) {
            current.push(line.slice(1));
        }
    }
    if ((exitCode !== 0 && exitCode !== 1) || !names.get(controlPid)?.length) {
        throw new Error(failure);
    }
    if (!pids.includes(controlPid)) names.delete(controlPid);
    return names;
}

/** lsof writes a backslash as `\\` and each byte outside ASCII as `\xc3`. */
function unescapeName(name: string): string {
    if (!name.includes("\\")) return name;
    const bytes = name.replace(/\\(?:x([0-9a-f]{2})|\\)/g, (_match, hex?: string) =>
        hex ? String.fromCharCode(Number.parseInt(hex, 16)) : "\\",
    );
    return Buffer.from(bytes, "latin1").toString("utf8");
}

/** The TCP ports each process listens on; processes without one are left out. */
async function readListeningPorts(
    pids: number[],
    run: CommandRunner = runCommand,
    controlPid: number = process.pid,
): Promise<Map<number, number[]>> {
    const names = await readNames(
        pids,
        ["-iTCP", "-sTCP:LISTEN"],
        run,
        controlPid,
        "Could not read listening ports",
    );
    const result = new Map<number, number[]>();
    for (const [pid, addresses] of names) {
        const ports = new Set<number>();
        for (const address of addresses) {
            const port = /:(\d+)$/.exec(address);
            if (port) ports.add(Number(port[1]));
        }
        if (ports.size > 0) {
            result.set(
                pid,
                [...ports].sort((a, b) => a - b),
            );
        }
    }
    return result;
}

async function readWorkingDirs(
    pids: number[],
    run: CommandRunner = runCommand,
    controlPid: number = process.pid,
): Promise<Map<number, string>> {
    const names = await readNames(
        pids,
        ["-d", "cwd"],
        run,
        controlPid,
        "Could not read working folders",
    );
    const result = new Map<number, string>();
    for (const [pid, [folder]] of names) {
        if (folder) result.set(pid, unescapeName(folder));
    }
    return result;
}

export { readListeningPorts, readWorkingDirs };
