import { spawn } from "child_process";
import { closeSync, openSync } from "fs";
import { mkdir } from "fs/promises";
import { homedir } from "os";
import { dirname } from "path";
import { buildShellPath } from "../shell-path";
import type { ProviderCommand } from "./provider-definitions";

const OUTPUT_BYTES = 4096;
const OUTPUT_LINES = 6;

/** Runs its arguments, under the same process id, once `go` arrives; not at all without it. */
const WAIT_FOR_GO = `read -r go && [ "$go" = go ] || exit 125; exec "$@" </dev/null`;

const ESCAPE = String.fromCharCode(27);
/** A carriage return, or a cursor move or erase that starts a line over. */
const REDRAW = new RegExp(String.raw`\r|${ESCAPE}\[[\d;]*[DGJK]`);
const SPINNER_FRAME = /^[\s◐-◓⠀-⣿|/\\-]+|[\s.…]+$/g;

interface RunOptions {
    /** Starts over with every run. */
    logFile: string;
    /** `beforeRun` resolving false: nothing runs and the result is null. */
    beforeRun: (pid: number) => Promise<boolean>;
}

interface UpdateCommandResult {
    /** null when nothing could be started, or a signal ended it. */
    exitCode: number | null;
    output: string;
}

function updateEnv({ env, unsetEnv = [] }: ProviderCommand): Record<string, string | undefined> {
    const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("TASKFLOW_"));
    const dropped = new Set(["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", ...unsetEnv]);
    const all = { ...Object.fromEntries(inherited), PATH: buildShellPath(), NO_COLOR: "1", ...env };
    return Object.fromEntries(Object.entries(all).filter(([name]) => !dropped.has(name)));
}

/** The end of the output as a terminal would show it. */
async function readOutput(logFile: string): Promise<string> {
    const log = Bun.file(logFile);
    const start = Math.max(0, log.size - OUTPUT_BYTES);
    const lines = (await log.slice(start).text()).split("\n").map((line) => {
        const states = line.split(REDRAW).map((state) => Bun.stripANSI(state).trimEnd());
        return states.filter((state) => state !== "").at(-1) ?? "";
    });
    // The first line is cut off somewhere, maybe inside an escape sequence.
    if (start > 0 && lines.length > 1) lines.shift();
    const shown = lines.filter((line) => line !== "");
    return shown
        .filter((line, index) => {
            const text = line.replace(SPINNER_FRAME, "");
            return text === "" || text !== shown[index + 1]?.replace(SPINNER_FRAME, "");
        })
        .slice(-OUTPUT_LINES)
        .join("\n");
}

function startWaiting(command: ProviderCommand, logFile: string) {
    const log = openSync(logFile, "w");
    try {
        return spawn("/bin/sh", ["-c", WAIT_FOR_GO, "sh", ...command.argv], {
            cwd: homedir(),
            detached: true,
            env: updateEnv(command),
            stdio: ["pipe", log, log],
        });
    } finally {
        closeSync(log);
    }
}

/**
 * Runs an update to its end, however long it takes. It outlives this process: it has its own
 * session and writes to a file, because a pipe would break it once nobody reads it.
 */
export async function runUpdateCommand(
    command: ProviderCommand,
    { logFile, beforeRun }: RunOptions,
): Promise<UpdateCommandResult | null> {
    await mkdir(dirname(logFile), { recursive: true });
    const child = startWaiting(command, logFile);
    const exited = new Promise<number | null>((resolve) => {
        child.once("exit", resolve);
    });
    const failed = new Promise<Error>((resolve) => {
        child.once("error", resolve);
    });
    // It may be gone before it is told to go; its exit code says so.
    child.stdin?.on("error", () => {});
    child.unref();

    if (child.pid === undefined) return { exitCode: null, output: (await failed).message };
    let go = false;
    try {
        go = await beforeRun(child.pid);
    } finally {
        // Nothing may come between the answer and `go`.
        child.stdin?.end(go ? "go\n" : undefined);
        if (!go) await exited;
    }
    if (!go) return null;
    return { exitCode: await exited, output: await readOutput(logFile) };
}
