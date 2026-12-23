import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { chmod, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { captureCliOutput, stopProbeTree, withProbeProcess } from "../../src/services/cli-probe";
import { expectRejects } from "../expect-rejects";

const posixOnly = it.skipIf(process.platform === "win32");

/** Ignores SIGTERM in a child, while the launcher itself exits on it. */
const STUBBORN_CHILD = `sh -c 'trap "" TERM; echo $$ > child; while :; do sleep 0.05; done' & echo $$ > launcher; wait`;

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cli-probe-"));
});
afterEach(async () => {
    for (const name of ["child", "launcher"]) {
        try {
            process.kill(Number(readFileSync(join(dir, name), "utf8")), "SIGKILL");
        } catch {
            // Already gone, as it should be.
        }
    }
    await rm(dir, { recursive: true, force: true });
});

/** Zombies count as gone: they only wait for their parent to collect them. */
function alive(name: string): boolean {
    const pid = readFileSync(join(dir, name), "utf8").trim();
    const { stdout } = Bun.spawnSync(["ps", "-o", "stat=", "-p", pid]);
    const state = stdout.toString().trim();
    return state !== "" && !state.startsWith("Z");
}

/** A pid file is written after the trap is installed, so its content means "ready". */
async function started(...names: string[]): Promise<void> {
    const deadline = Date.now() + 3_000;
    const ready = (name: string) =>
        existsSync(join(dir, name)) && readFileSync(join(dir, name), "utf8").trim() !== "";
    while (!names.every(ready)) {
        if (Date.now() > deadline) throw new Error("The test process did not start");
        await Bun.sleep(10);
    }
}

describe("captureCliOutput", () => {
    posixOnly("passes text on stdin and then ends it", async () => {
        const result = await captureCliOutput(["cat"], { stdin: "one\ntwo\n", timeoutMs: 5000 });
        expect(result).toEqual({ stdout: "one\ntwo\n", stderr: "", exitCode: 0 });
    });

    posixOnly("runs in the given folder and reports the exit code", async () => {
        const result = await captureCliOutput(["sh", "-c", "pwd -P; echo oops >&2; exit 3"], {
            cwd: dir,
        });
        expect(result?.stdout.trim().endsWith(dir.split("/").pop() ?? "")).toBe(true);
        expect(result?.stderr.trim()).toBe("oops");
        expect(result?.exitCode).toBe(3);
    });

    posixOnly("stays in the backend's process group, so Ctrl-C reaches it", async () => {
        const group = async (options: { waitForExit?: boolean }) => {
            const result = await captureCliOutput(["sh", "-c", "ps -o pgid= -p $$"], options);
            return result?.stdout.trim();
        };
        const own = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(process.pid)]);
        expect(await group({})).toBe(own.stdout.toString().trim());
        // Its caller stops it, and needs a group to do that with.
        expect(await group({ waitForExit: true })).not.toBe(own.stdout.toString().trim());
    });

    posixOnly("a timeout stops the command without waitForExit too", async () => {
        const script = "echo $$ > launcher; exec >&- 2>&-; while :; do sleep 0.05; done";
        expect(
            await captureCliOutput(["sh", "-c", script], { cwd: dir, timeoutMs: 300 }),
        ).toBeNull();
        const deadline = Date.now() + 1_000;
        while (alive("launcher") && Date.now() < deadline) await Bun.sleep(10);
        expect(alive("launcher")).toBe(false);
    });

    posixOnly("times out a command that closed its output but keeps running", async () => {
        const script = "echo $$ > launcher; exec >&- 2>&-; while :; do sleep 0.05; done";
        const startedAt = Date.now();
        const result = await captureCliOutput(["sh", "-c", script], {
            cwd: dir,
            timeoutMs: 300,
            waitForExit: true,
        });
        expect(result).toBeNull();
        expect(Date.now() - startedAt).toBeLessThan(1_500);
        expect(alive("launcher")).toBe(false);
    });

    posixOnly("stops the command at once when aborted", async () => {
        const script = "echo $$ > launcher; exec >&- 2>&-; while :; do sleep 0.05; done";
        const controller = new AbortController();
        const run = captureCliOutput(["sh", "-c", script], {
            cwd: dir,
            timeoutMs: 10_000,
            signal: controller.signal,
            waitForExit: true,
        });
        await started("launcher");
        const abortedAt = Date.now();
        controller.abort();
        expect(await run).toBeNull();
        expect(Date.now() - abortedAt).toBeLessThan(1_000);
        expect(alive("launcher")).toBe(false);
    });

    posixOnly("starts nothing once aborted", async () => {
        const script = "echo $$ > launcher";
        const options = { cwd: dir, signal: AbortSignal.abort() };
        expect(await captureCliOutput(["sh", "-c", script], options)).toBeNull();
        expect(existsSync(join(dir, "launcher"))).toBe(false);
    });

    posixOnly("stops a child that outlives its launcher", async () => {
        const controller = new AbortController();
        const run = captureCliOutput(["sh", "-c", STUBBORN_CHILD], {
            cwd: dir,
            timeoutMs: 10_000,
            signal: controller.signal,
            waitForExit: true,
        });
        await started("launcher", "child");
        const abortedAt = Date.now();
        controller.abort();
        expect(await run).toBeNull();
        expect(Date.now() - abortedAt).toBeLessThan(1_100);
        expect(alive("launcher")).toBe(false);
        expect(alive("child")).toBe(false);
    });

    posixOnly("waitForExit also stops what a finished command left running", async () => {
        const script = `sh -c 'echo $$ > child; exec >&- 2>&-; while :; do sleep 0.05; done' &
            while [ ! -s child ]; do sleep 0.01; done; echo done`;
        const result = await captureCliOutput(["sh", "-c", script], {
            cwd: dir,
            waitForExit: true,
        });
        expect(result?.stdout.trim()).toBe("done");
        expect(alive("child")).toBe(false);
    });
});

describe("stopProbeTree", () => {
    posixOnly("on Windows, waits for taskkill even when the launcher is already gone", async () => {
        const fake = join(dir, "taskkill");
        await writeFile(fake, `#!/bin/sh\nsleep 0.2\necho "$@" > '${dir}/killed'\n`);
        await chmod(fake, 0o755);
        const { PATH } = process.env;
        const platform = Object.getOwnPropertyDescriptor(process, "platform");
        process.env.PATH = `${dir}:${PATH}`;
        Object.defineProperty(process, "platform", { ...platform, value: "win32" });
        try {
            await stopProbeTree({ pid: 4242, exited: Promise.resolve(0), kill: () => {} });
        } finally {
            if (platform) Object.defineProperty(process, "platform", platform);
            process.env.PATH = PATH;
        }
        expect(readFileSync(join(dir, "killed"), "utf8").trim()).toBe("/PID 4242 /T /F");
    });
});

describe("withProbeProcess", () => {
    posixOnly("waitForExit settles only after the whole process group is gone", async () => {
        const controller = new AbortController();
        const run = withProbeProcess(
            ["sh", "-c", STUBBORN_CHILD],
            { env: process.env, cwd: dir },
            {},
            () => new Promise<never>(() => {}),
            { signal: controller.signal, waitForExit: true },
        );
        const rejected = expectRejects(run, "Probe cancelled");
        await started("launcher", "child");
        const abortedAt = Date.now();
        controller.abort();
        await rejected;
        expect(Date.now() - abortedAt).toBeLessThan(1_100);
        expect(alive("launcher")).toBe(false);
        expect(alive("child")).toBe(false);
    });

    it("waitForExit gives up on a fake child that never exits", async () => {
        let killed = 0;
        const silent = () => new ReadableStream<Uint8Array>();
        const startedAt = Date.now();
        const result = await withProbeProcess(
            ["fake"],
            { env: {} },
            {
                spawn: () => ({
                    stdout: silent(),
                    stderr: silent(),
                    write: () => Promise.resolve(),
                    end: () => Promise.resolve(),
                    exited: new Promise<number>(() => {}),
                    kill: () => {
                        killed++;
                    },
                }),
            },
            () => Promise.resolve("answer"),
            { waitForExit: true },
        );
        expect(result).toBe("answer");
        expect(killed).toBe(1);
        expect(Date.now() - startedAt).toBeLessThan(1_500);
    });
});
