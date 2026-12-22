import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm } from "fs/promises";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { expectRejects } from "../../../../tests/expect-rejects";
import { isPidAlive } from "../../pid-alive";
import { buildShellPath } from "../../shell-path";
import { runUpdateCommand } from "../update-runner";

const RUNNER = join(import.meta.dir, "..", "update-runner.ts");

let dir: string;
let logFile: string;

// The first call asks the user's login shell, which can take long on a busy machine.
beforeAll(() => {
    buildShellPath();
}, 60_000);

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "taskflow update runner-"));
    logFile = join(dir, "logs", "kimi.log");
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

async function script(body: string): Promise<string> {
    const path = join(dir, `script-${crypto.randomUUID()}.sh`);
    await Bun.write(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    return path;
}

async function run(body: string, ...args: string[]) {
    return runUpdateCommand(
        { argv: [await script(body), ...args] },
        { logFile, beforeRun: () => Promise.resolve(true) },
    );
}

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!(await condition())) {
        if (Date.now() > deadline) throw new Error("Timed out");
        await Bun.sleep(10);
    }
}

describe("output", () => {
    test("holds both streams, and the exit code comes with it", async () => {
        expect(await run("echo out; echo err >&2; exit 3")).toEqual({
            exitCode: 3,
            output: "out\nerr",
        });
        expect(await readFile(logFile, "utf-8")).toBe("out\nerr\n");
    });

    test("starts over with every run", async () => {
        await run("echo first");
        expect(await run("echo second")).toEqual({ exitCode: 0, output: "second" });
    });

    test("is the last 6 lines that say something", async () => {
        const result = await run("for i in 1 2 3 4 5 6 7 8; do echo line $i; echo; done");
        expect(result?.output).toBe("line 3\nline 4\nline 5\nline 6\nline 7\nline 8");
    });

    test("is cut to the last 4 KB, at the start of a line", async () => {
        const result = await run(
            `head -c 5000 /dev/zero | tr '\\0' x; echo; head -c 3000 /dev/zero | tr '\\0' y; echo; echo end`,
        );
        expect(result?.output).toBe(`${"y".repeat(3000)}\nend`);
    });

    test("keeps the end of a line redrawn for more than 4 KB", async () => {
        const result = await run(
            String.raw`i=0; while [ $i -lt 600 ]; do printf '\033[999D\033[Jworking'; i=$((i + 1)); done; printf '\rupdate failed\n'`,
        );
        expect(result?.output).toBe("update failed");
    });

    test("keeps a single line longer than 4 KB, cut", async () => {
        const result = await run("head -c 5000 /dev/zero | tr '\\0' x; echo");
        expect(result?.output).toBe("x".repeat(4095));
    });

    test("that can't be read leaves the exit code", async () => {
        const result = await run(`rm "${logFile}"; mkdir "${logFile}"`);
        expect(result?.exitCode).toBe(0);
        expect(result?.output).toContain("Could not read the output");
    });

    test("has no colors and only the last state of a redrawn line", async () => {
        const result = await run(
            String.raw`printf '\033[32mgreen\033[0m\r\n10%%\r50%%\r100%%\ndone\n'`,
        );
        expect(result?.output).toBe("green\n100%\ndone");
    });

    test("shows a spinner once", async () => {
        const frames = ["◒  Upgrading", "◐  Upgrading.", "◓  Upgrading..", "◑  Upgrading..."]
            .map((frame) => String.raw`\033[999D\033[J${frame}`)
            .join("");
        const result = await run(
            String.raw`printf '\033[?25l${frames}${frames}\033[999D\033[J◇  Upgrade complete\n\033[?25h'`,
        );
        expect(result?.output).toBe("◇  Upgrade complete");
    });

    test("shows a spinner that prints a line per frame once", async () => {
        const result = await run(
            "printf '◒  Upgrading\\n◐  Upgrading.\\n◓  Upgrading..\\n◑  Upgrading...\\nfailed\\n'",
        );
        expect(result?.output).toBe("◑  Upgrading...\nfailed");
    });
});

describe("the command", () => {
    test("reads nothing from a prompt", async () => {
        expect(await run('read -r answer || echo "no answer"')).toEqual({
            exitCode: 0,
            output: "no answer",
        });
    });

    test("gets its arguments intact", async () => {
        const args = ["two words", `a "quoted" 'one'`, "$HOME;`id`", ""];
        const result = await run(`for arg in "$@"; do printf '[%s]\\n' "$arg"; done`, ...args);
        expect(result?.output).toBe(args.map((arg) => `[${arg}]`).join("\n"));
    });

    test("runs in the home folder with the shell path and no colors", async () => {
        const result = await run('pwd -P; echo "$NO_COLOR"; echo "$PATH"');
        const [folder, noColor, path] = result?.output.split("\n") ?? [];
        expect(folder).toBe(homedir());
        expect(noColor).toBe("1");
        expect(path).toContain("/usr/bin");
    });

    test("gets the environment without what belongs to Taskflow and a parent agent", async () => {
        const inherited = {
            TASKFLOW_API_TOKEN: "secret",
            CLAUDECODE: "1",
            CLAUDE_CODE_ENTRYPOINT: "cli",
            UPDATE_TEST_UNSET: "1",
            UPDATE_TEST_KEPT: "kept",
        };
        Object.assign(process.env, inherited);
        try {
            const result = await runUpdateCommand(
                {
                    argv: [
                        await script(
                            'echo "[$TASKFLOW_API_TOKEN$CLAUDECODE$CLAUDE_CODE_ENTRYPOINT$UPDATE_TEST_UNSET]"\necho "$UPDATE_TEST_KEPT $UPDATE_TEST_OWN"',
                        ),
                    ],
                    env: { UPDATE_TEST_OWN: "own", UPDATE_TEST_UNSET: "2" },
                    unsetEnv: ["UPDATE_TEST_UNSET"],
                },
                { logFile, beforeRun: () => Promise.resolve(true) },
            );
            expect(result?.output).toBe("[]\nkept own");
        } finally {
            for (const name of Object.keys(inherited)) Reflect.deleteProperty(process.env, name);
        }
    });

    test("does not see the package manager that started this backend", async () => {
        const inherited = {
            npm_config_user_agent: "bun/1.5.0 npm/? node/v26.12.1 darwin arm64",
            npm_execpath: "/somewhere/bin/bun",
            npm_command: "run-script",
            npm_lifecycle_event: "dev",
            npm_package_name: "@taskflow/backend",
            npm_config_registry: "https://registry.example.com/",
        };
        const saved = Object.keys(inherited).map((name) => [name, process.env[name]] as const);
        Object.assign(process.env, inherited);
        try {
            const names = Object.keys(inherited).join("|");
            const result = await run(`env | grep -E "^(${names})="`);
            // The user's own npm settings stay.
            expect(result?.output).toBe("npm_config_registry=https://registry.example.com/");
        } finally {
            for (const [name, value] of saved) {
                if (value === undefined) Reflect.deleteProperty(process.env, name);
                else process.env[name] = value;
            }
        }
    });

    test("that does not exist fails with a message", async () => {
        const result = await runUpdateCommand(
            { argv: [join(dir, "missing")] },
            { logFile, beforeRun: () => Promise.resolve(true) },
        );
        expect(result?.exitCode).toBeGreaterThan(0);
        expect(result?.output).toContain("missing");
    });
});

describe("before it runs", () => {
    test("its process id is known, and stays the same", async () => {
        const pids: number[] = [];
        const result = await runUpdateCommand(
            { argv: [await script("echo $$")] },
            {
                logFile,
                beforeRun(pid) {
                    pids.push(pid);
                    return Promise.resolve(true);
                },
            },
        );
        expect(result?.output).toBe(String(pids[0]));
    });

    test("it can be called off", async () => {
        const marker = join(dir, "marker");
        let waiting = 0;
        const result = await runUpdateCommand(
            { argv: [await script(`touch "${marker}"`)] },
            {
                logFile,
                beforeRun(pid) {
                    waiting = pid;
                    return Promise.resolve(false);
                },
            },
        );
        expect(result).toBeNull();
        expect(isPidAlive(waiting)).toBe(false);
        expect(await Bun.file(marker).exists()).toBe(false);
    });

    test("a failure calls it off too", async () => {
        const marker = join(dir, "marker");
        let waiting = 0;
        await expectRejects(
            runUpdateCommand(
                { argv: [await script(`touch "${marker}"`)] },
                {
                    logFile,
                    beforeRun(pid) {
                        waiting = pid;
                        return Promise.reject(new Error("no lock"));
                    },
                },
            ),
            /no lock/,
        );
        expect(isPidAlive(waiting)).toBe(false);
        expect(await Bun.file(marker).exists()).toBe(false);
    });
});

describe("when the backend goes away", () => {
    /** Runs the command from a process of its own. */
    async function startBackend(command: string, beforeRun: string) {
        const driver = join(dir, "driver.ts");
        await Bun.write(
            driver,
            `import { runUpdateCommand } from ${JSON.stringify(RUNNER)};
            const pidFile = ${JSON.stringify(join(dir, "pid"))};
            await runUpdateCommand(
                { argv: [${JSON.stringify(command)}] },
                { logFile: ${JSON.stringify(logFile)}, beforeRun: ${beforeRun} },
            );`,
        );
        // A plain shell: this process looks up its PATH again, and the user's may start slowly.
        const env = { ...process.env, SHELL: "/bin/sh" };
        return Bun.spawn([process.execPath, driver], { env, stdout: "inherit", stderr: "inherit" });
    }

    test("a running update finishes", async () => {
        const started = join(dir, "started");
        const release = join(dir, "release");
        const group = join(dir, "group");
        const marker = join(dir, "marker");
        const command = await script(
            `ps -o pgid= -p $$ > "${group}"; echo $$ > "${started}"; n=0; while [ ! -e "${release}" ] && [ $n -lt 400 ]; do n=$((n + 1)); sleep 0.05; done; echo a; echo b >&2; echo done > "${marker}"`,
        );
        const backend = await startBackend(command, "async () => true");
        await until(() => Bun.file(started).size > 0);
        // A group of its own: a signal to the backend's group doesn't reach it.
        expect((await readFile(group, "utf-8")).trim()).toBe(
            (await readFile(started, "utf-8")).trim(),
        );
        backend.kill("SIGKILL");
        await backend.exited;
        await Bun.write(release, "");
        await until(() => Bun.file(marker).exists());
        expect(await readFile(logFile, "utf-8")).toBe("a\nb\n");
    }, 20_000);

    test("an update that was not started yet never is", async () => {
        const marker = join(dir, "marker");
        const command = await script(`touch "${marker}"`);
        const backend = await startBackend(
            command,
            `async (pid) => {
                await Bun.write(pidFile, String(pid));
                process.kill(process.pid, "SIGKILL");
                return true;
            }`,
        );
        await backend.exited;
        const pid = Number(await readFile(join(dir, "pid"), "utf-8"));
        await until(() => !isPidAlive(pid));
        expect(await Bun.file(marker).exists()).toBe(false);
    }, 20_000);
});
