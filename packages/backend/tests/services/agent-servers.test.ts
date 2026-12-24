import { describe, expect, it } from "bun:test";
import { findAgentJobs, findServers } from "../../src/services/agent-servers";
import type { ProcessLaunch } from "../../src/services/darwin-process-table";
import type { ProcessRow } from "../../src/services/process-stopper";

const BACKEND = 10;
const HOME = "HOME=/Users/me";
/** An environment macOS doesn't show. */
const HIDDEN = null;
/** A readable environment without a session. */
const NO_SESSION = "";

type Line = [
    pid: number,
    ppid: number,
    pgid: number,
    command: string | string[],
    session: string | null,
];

const backend: Line = [BACKEND, 1, BACKEND, "taskflow-backend", NO_SESSION];
const agent: Line = [20, BACKEND, 20, "/Users/me/.local/bin/claude --verbose", "s1"];
const zsh = (pid: number, ppid = 20): Line => [
    pid,
    ppid,
    pid,
    ["/bin/zsh", "-c", "source /x/snapshot.sh && eval 'the command'"],
    HIDDEN,
];

/** What a scan finds in a process table whose `listening` pids hold these ports. */
function scan(lines: Line[], listening: Record<number, number[]>) {
    const rows: ProcessRow[] = [];
    const launches = new Map<number, ProcessLaunch>();
    for (const [pid, ppid, pgid, command, session] of lines) {
        rows.push({ pid, ppid, pgid, startedSec: 1000 + pid });
        launches.set(pid, {
            argv: typeof command === "string" ? command.split(" ") : command,
            env:
                session === HIDDEN
                    ? []
                    : session === NO_SESSION
                      ? [HOME]
                      : [HOME, `TASKFLOW_SESSION_ID=${session}`],
        });
    }
    const jobs = findAgentJobs(rows, (pid) => launches.get(pid) ?? null, BACKEND);
    const candidates = jobs.candidates.map((job) => job.pid);
    const ports = new Map(
        Object.entries(listening)
            .map(([pid, held]): [number, number[]] => [Number(pid), held])
            .filter(([pid]) => candidates.includes(pid)),
    );
    return { candidates, ...findServers(jobs, ports) };
}

/** The same for a chat's command: the backend, its agent and these processes below. */
const scanChat = (lines: Line[], listening: Record<number, number[]>) =>
    scan([backend, agent, ...lines], listening);

const pids = (found: ReturnType<typeof scan>) => found.servers.map((server) => server.pid);
const stops = (found: ReturnType<typeof scan>) => found.servers.map((server) => server.stop.pid);
const command = (rootPid: number, serverPid: number, sessionId = "s1") => ({
    sessionId,
    rootPid,
    rootStartedSec: 1000 + rootPid,
    serverPid,
});

describe("findServers", () => {
    it("finds Metro started through zsh", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "bun run start", "s1"],
                [32, 31, 30, "node /p/node_modules/.bin/expo start --port 8086", "s1"],
            ],
            { 32: [8086] },
        );
        expect(found.servers).toEqual([
            {
                pid: 32,
                startedSec: 1032,
                argv: ["node", "/p/node_modules/.bin/expo", "start", "--port", "8086"],
                mark: { sessionId: "s1" },
                ports: [8086],
                stop: { pid: 31, startedSec: 1031 },
            },
        ]);
        expect(found.serverCommands).toEqual([command(30, 32)]);
    });

    it("reads the task and the project of a session", () => {
        const env = ["TASKFLOW_SESSION_ID=s1", "TASKFLOW_TASK_ID=t1", "TASKFLOW_PROJECT_ID=p1"];
        const jobs = findAgentJobs(
            [{ pid: 40, ppid: 1, pgid: 40, startedSec: 5 }],
            () => ({ argv: ["node", "x.js"], env }),
            BACKEND,
        );
        expect(jobs.candidates).toEqual([
            {
                pid: 40,
                startedSec: 5,
                argv: ["node", "x.js"],
                mark: { sessionId: "s1", taskId: "t1", projectId: "p1" },
            },
        ]);
    });

    it("gives a process with a hidden environment to its ancestor's session", () => {
        const found = scanChat([zsh(30), [31, 30, 30, "/usr/bin/python3 -m http.server", HIDDEN]], {
            31: [8000],
        });
        expect(found.servers.map((server) => server.mark)).toEqual([{ sessionId: "s1" }]);
        expect(found.serverCommands).toEqual([command(30, 31)]);
    });

    it("finds a server whose launcher cleared the environment, as Turborepo does", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "node /p/node_modules/.bin/turbo dev", "s1"],
                [32, 31, 32, "npm run dev", NO_SESSION],
                [33, 32, 32, "node server.js", NO_SESSION],
            ],
            { 33: [3000] },
        );
        expect(found.servers).toMatchObject([
            { pid: 33, mark: { sessionId: "s1" }, stop: { pid: 31 } },
        ]);
        expect(found.serverCommands).toEqual([command(30, 33)]);
    });

    it("gives an unmarked process to the nearest session above it", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "/x/taskflow-backend", "s1"],
                [32, 31, 32, "claude --verbose", "s2"],
                zsh(33, 32),
                [34, 33, 33, "node server.js", NO_SESSION],
            ],
            { 34: [3000] },
        );
        expect(found.servers.map((server) => server.mark)).toEqual([{ sessionId: "s2" }]);
    });

    it("leaves out an MCP server that its agent started without the marker, as Codex does", () => {
        const codex: Line[] = [
            [20, BACKEND, 20, "node /Users/me/.bun/bin/codex app-server", "s1"],
            [21, 20, 20, "/x/codex-darwin-arm64/bin/codex app-server", "s1"],
        ];
        const mcp: Line[] = [
            [31, 21, 31, "uv run dashboard", NO_SESSION],
            [32, 31, 31, "python3 dashboard.py", NO_SESSION],
            [33, 32, 31, "/usr/bin/python3 -m http.server", HIDDEN],
        ];
        for (const lines of [
            [backend, ...codex, ...mcp],
            // In a chat's command, below its own agent.
            [backend, agent, zsh(30), [21, 30, 30, "codex exec", "s1"] satisfies Line, ...mcp],
        ]) {
            const found = scan(lines, { 31: [8000], 32: [8001], 33: [8002] });
            expect(found.servers).toEqual([]);
            expect(found.serverCommands).toEqual([]);
        }
    });

    it("gives a hidden environment under an unmarked parent to nobody", () => {
        const found = scan(
            [
                [40, 1, 40, "node parent.js", NO_SESSION],
                [41, 40, 40, "/usr/bin/python3 -m http.server", HIDDEN],
            ],
            { 41: [8000] },
        );
        expect(found.candidates).toEqual([]);
        expect(found.servers).toEqual([]);
    });

    it("doesn't give the backend's own session to what it starts", () => {
        const found = scan(
            [
                [BACKEND, 1, BACKEND, "taskflow-backend", "outer"],
                [20, BACKEND, 20, "/bin/zsh", HIDDEN],
                [30, 20, 30, "/usr/bin/python3 -m http.server", HIDDEN],
            ],
            { 30: [8000] },
        );
        expect(found.servers).toEqual([]);
    });

    it("lists a server whose agent is gone", () => {
        const found = scanChat([[40, 1, 40, "node server.js", "s0"]], { 40: [3000] });
        expect(pids(found)).toEqual([40]);
        expect(found.servers[0].mark).toEqual({ sessionId: "s0" });
        expect(found.serverCommands).toEqual([]);
    });

    it("takes a test script with a helper server for work", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "bash run-game-tests.sh", HIDDEN],
                [32, 31, 30, "python3 sink.py", "s1"],
                [33, 31, 30, "/x/godot --headless", "s1"],
            ],
            { 32: [9000] },
        );
        expect(pids(found)).toEqual([32]);
        expect(stops(found)).toEqual([32]);
        expect(found.serverCommands).toEqual([]);
    });

    describe("output filters", () => {
        const server: Line = [31, 30, 30, "bun run src/index.ts", "s1"];

        it("beside a server aren't work", () => {
            const found = scanChat([zsh(30), server, [32, 30, 30, "tee log", HIDDEN]], {
                31: [3000],
            });
            expect(found.serverCommands).toEqual([command(30, 31)]);
        });

        it("don't hide a watcher beside the server", () => {
            const found = scanChat(
                [
                    zsh(30),
                    server,
                    [32, 30, 30, "tee log", HIDDEN],
                    [33, 30, 30, "node /p/node_modules/.bin/tsc --watch", "s1"],
                ],
                { 31: [3000] },
            );
            expect(pids(found)).toEqual([31]);
            expect(found.serverCommands).toEqual([]);
        });

        // Claude's shells replace grep with a function, so a forked shell stays above it. zsh
        // blanks that fork's arguments.
        it("may run below a forked shell", () => {
            for (const fork of [
                ["_", "", ""],
                ["/bin/zsh", "-c", "source /x/snapshot.sh"],
            ]) {
                const found = scanChat(
                    [
                        zsh(30),
                        server,
                        [32, 30, 30, fork, HIDDEN],
                        [33, 32, 30, "ugrep -G ready", "s1"],
                    ],
                    { 31: [3000] },
                );
                expect(found.serverCommands).toEqual([command(30, 31)]);
            }
        });

        it("don't hide work in a forked shell", () => {
            for (const [line, below] of [
                ["sleep 60", []],
                ["pytest -q", [[34, 32, 30, "tail -5", HIDDEN]]],
            ] satisfies Array<[string, Line[]]>) {
                const found = scanChat(
                    [
                        zsh(30),
                        server,
                        [32, 30, 30, ["/bin/zsh", "-c", "a loop"], HIDDEN],
                        [33, 32, 30, line, "s1"],
                        ...below,
                    ],
                    { 31: [3000] },
                );
                expect(found.serverCommands).toEqual([]);
            }
        });

        it("don't hide a shell that waits for nothing visible", () => {
            const found = scanChat(
                [zsh(30), server, [32, 30, 30, ["/bin/zsh", "-c", "a loop"], HIDDEN]],
                { 31: [3000] },
            );
            expect(found.serverCommands).toEqual([]);
        });
    });

    describe("MCP servers", () => {
        it("are left out while their agent runs", () => {
            const found = scanChat([[21, 20, 20, "node mcp.js", "s1"]], { 21: [4000] });
            expect(found.candidates).toEqual([]);
        });

        it("are left out when only their launcher has exited", () => {
            const found = scanChat([[21, 1, 20, "node mcp.js", "s1"]], { 21: [4000] });
            expect(found.candidates).toEqual([]);
        });

        it("are listed once their agent is gone", () => {
            const found = scanChat([[41, 1, 25, "node mcp.js", "s0"]], { 41: [4000] });
            expect(pids(found)).toEqual([41]);
        });

        it("of a nested agent are left out", () => {
            const found = scanChat(
                [zsh(30), [31, 30, 30, "claude -p", "s1"], [32, 31, 30, "node mcp.js", "s1"]],
                { 32: [4000] },
            );
            expect(found.candidates).not.toContain(32);
            expect(found.serverCommands).toEqual([]);
        });
    });

    describe("an agent's own helper", () => {
        const helper = "/x/opencode.exe serve --stdio --port 0";

        it("is left out while the agent runs", () => {
            const found = scan(
                [
                    backend,
                    [20, BACKEND, 20, "node /x/bin/opencode acp", "s1"],
                    [21, 20, 21, helper, "s1"],
                ],
                { 21: [5000] },
            );
            expect(found.candidates).toEqual([]);
            expect(found.serverCommands).toEqual([]);
        });

        it("is listed when it was left over", () => {
            const found = scan(
                [
                    backend,
                    [50, 1, 50, "node /x/bin/opencode acp", "s1"],
                    [51, 50, 51, helper, "s1"],
                ],
                { 51: [5000] },
            );
            expect(pids(found)).toEqual([51]);
            expect(stops(found)).toEqual([51]);
        });
    });

    describe("left out by name", () => {
        const names = [
            "/x/chrome --remote-debugging-port=9222",
            ["/Applications/Docker.app/Contents/MacOS/Docker Desktop"],
            "/x/platform-tools/adb -L tcp:5037 fork-server server",
            "/opt/homebrew/bin/watchman --foreground",
            "node /x/node_modules/agent-device/dist/src/internal/daemon.js",
            "/x/bin/java -cp x.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.10",
            "/x/bin/java -cp x.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon --port",
            "/x/opencode.exe serve --service",
        ];
        for (const name of names) {
            it(String(name), () => {
                const found = scan([[40, 1, 40, name, "s1"]], { 40: [9222] });
                expect(found.candidates).toEqual([40]);
                expect(found.servers).toEqual([]);
            });
        }

        it("but not a tool that ships inside Xcode", () => {
            const python = "/Applications/Xcode.app/Contents/Developer/usr/bin/python3 -m x";
            expect(pids(scan([[40, 1, 40, python, "s1"]], { 40: [8000] }))).toEqual([40]);
        });
    });

    it("takes a listening parent and child for one server", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "node server.js", "s1"],
                [32, 31, 30, "node between.js", "s1"],
                [33, 32, 30, "node worker.js", "s1"],
            ],
            { 31: [3001, 3000], 33: [3000, 24678] },
        );
        expect(found.servers).toHaveLength(1);
        expect(found.servers[0]).toMatchObject({ pid: 31, ports: [3000, 3001, 24678] });
        expect(found.serverCommands).toEqual([command(30, 31)]);
    });

    it("keeps two servers under one launcher apart", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "node /p/node_modules/.bin/turbo dev", "s1"],
                [32, 31, 30, "node a.js", "s1"],
                [33, 31, 30, "node b.js", "s1"],
            ],
            { 32: [3000], 33: [4000] },
        );
        expect(pids(found)).toEqual([32, 33]);
        expect(stops(found)).toEqual([32, 33]);
        expect(found.serverCommands).toEqual([command(30, 32)]);
    });

    describe("a test runner is work", () => {
        for (const runner of [
            "node /p/node_modules/.bin/playwright test",
            "bun test",
            "bun test server",
            "bash run-tests.sh",
            "bash dev",
            "node dev",
            "python3 -m pytest",
            "bun run src/start.ts",
            "bun run start.ts",
            "/x/bin/python3 /x/bin/pytest server",
            "python3 -m pytest server",
            "node /p/node_modules/.bin/jest server",
            "node /p/node_modules/.bin/vitest watch",
            "node-tap run server",
            "node /p/node_modules/jest-cli/bin/jest.js server",
            "node /p/node_modules/.bin/wdio start",
            "node --import tsx srv.js --watch",
            "/x/bin/check /p/tests/server",
            "node /p/run-e2e.js /p/apps/server",
            "bun /p/scripts/dev",
            "bun run /p/scripts/e2e",
        ]) {
            it(runner, () => {
                const found = scanChat(
                    [zsh(30), [31, 30, 30, runner, "s1"], [32, 31, 30, "node server.js", "s1"]],
                    { 32: [3000] },
                );
                expect(pids(found)).toEqual([32]);
                expect(stops(found)).toEqual([32]);
                expect(found.serverCommands).toEqual([]);
            });
        }
    });

    it("finds Next.js behind npm", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, ["npm run dev", "", ""], "s1"],
                [32, 31, 30, ["sh", "-c", "next dev"], HIDDEN],
                [33, 32, 30, "node /p/node_modules/.bin/next dev", "s1"],
                [34, 33, 30, ["next-server (v15.1.0)"], "s1"],
            ],
            { 34: [3000] },
        );
        expect(pids(found)).toEqual([34]);
        expect(stops(found)).toEqual([31]);
        expect(found.serverCommands).toEqual([command(30, 34)]);
    });

    it("takes work that lost its parent inside the command for work", () => {
        const found = scanChat(
            [zsh(30), [31, 30, 30, "node server.js", "s1"], [32, 1, 30, "node work.js", "s1"]],
            { 31: [3000] },
        );
        expect(pids(found)).toEqual([31]);
        expect(found.serverCommands).toEqual([]);
    });

    // A shell given one simple command replaces itself with it.
    it("stops a launcher that is the whole command", () => {
        const found = scanChat(
            [
                [30, 20, 30, "node /p/node_modules/.bin/nodemon srv.js", "s1"],
                [31, 30, 30, "node srv.js", "s1"],
            ],
            { 31: [3000] },
        );
        expect(stops(found)).toEqual([30]);
        expect(found.serverCommands).toEqual([command(30, 31)]);
    });

    describe("a nested agent", () => {
        it("is work, and Stop on its server leaves its shell", () => {
            const found = scanChat(
                [
                    zsh(30),
                    [31, 30, 30, "claude -p", "s1"],
                    zsh(32, 31),
                    [33, 32, 32, "node server.js", "s1"],
                ],
                { 33: [3000] },
            );
            expect(pids(found)).toEqual([33]);
            expect(stops(found)).toEqual([33]);
            expect(found.serverCommands).toEqual([]);
        });

        it("has its helper left out", () => {
            const found = scanChat(
                [
                    zsh(30),
                    [31, 30, 30, "opencode run", "s1"],
                    [32, 31, 32, "/x/opencode.exe serve", "s1"],
                ],
                { 32: [5000] },
            );
            expect(found.servers).toEqual([]);
            expect(found.serverCommands).toEqual([]);
        });

        for (const [name, cli] of [
            ["its package", "node /x/node_modules/@openai/codex/bin/codex.js exec"],
            ["the title Kimi gives itself", ["kimi-code", ""]],
        ] satisfies Array<[string, string | string[]]>) {
            it(`is known by ${name} too`, () => {
                const found = scanChat(
                    [
                        zsh(30),
                        [31, 30, 30, cli, "s1"],
                        zsh(32, 31),
                        [33, 32, 32, "node server.js", "s1"],
                    ],
                    { 33: [3000] },
                );
                expect(stops(found)).toEqual([33]);
            });
        }

        it("started as a server is listed, and its chat still waits", () => {
            const found = scanChat([zsh(30), [31, 30, 30, "opencode serve", "s1"]], {
                31: [4096],
            });
            expect(pids(found)).toEqual([31]);
            expect(found.serverCommands).toEqual([]);
        });
    });

    it("counts an automated browser as listening without listing it", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "/x/chrome --remote-debugging-port=9222", "s1"],
                [32, 31, 30, "/x/chrome-helper --type=renderer", "s1"],
            ],
            { 31: [9222] },
        );
        expect(found.candidates).toContain(31);
        expect(found.servers).toEqual([]);
        expect(found.serverCommands).toEqual([command(30, 31)]);
    });

    it("lists a nested Taskflow's server for its own session", () => {
        const found = scanChat([zsh(30), [31, 30, 30, "node server.js", "s2"]], { 31: [3000] });
        expect(found.servers.map((server) => server.mark.sessionId)).toEqual(["s2"]);
        expect(found.serverCommands).toEqual([]);
    });

    it("ends on a loop in the parent links", () => {
        const found = scan(
            [
                [31, 32, 31, "npm run dev", "s1"],
                [32, 31, 31, "node server.js", "s1"],
            ],
            { 32: [3000] },
        );
        expect(pids(found)).toEqual([32]);
        const hidden = scan(
            [
                [31, 32, 31, "/bin/a", HIDDEN],
                [32, 31, 31, "/bin/b", HIDDEN],
            ],
            {},
        );
        expect(hidden.candidates).toEqual([]);
    });

    describe("launchers", () => {
        const launchers: Array<[name: string, launcher: string | string[]]> = [
            ["pnpm through node", "node /opt/bin/pnpm run web"],
            ["pnpm's own file", "node /x/pnpm/bin/pnpm.cjs run web"],
            ["bun run with a filter", "bun run --filter web dev"],
            ["bun x", "bun x some-tool"],
            ["bun dev", "bun dev"],
            ["node --watch", "node --watch srv.js"],
            ["node --watch-path", "node --watch-path=src srv.js"],
            ["node --watch after a value", "node --import tsx -r dotenv/config --watch srv.js"],
            ["a login shell", ["/bin/zsh", "-lc", "node srv.js"]],
            ["a shell with an option", ["/bin/bash", "-o", "pipefail", "-ec", "node srv.js"]],
            ["uv run", "uv run app.py"],
            ["env", "env -i node srv.js"],
            ["Django", "python3 manage.py runserver"],
            ["tsx", "node /p/node_modules/.bin/tsx srv.ts"],
        ];
        for (const [name, launcher] of launchers) {
            it(name, () => {
                const found = scanChat(
                    [zsh(30), [31, 30, 30, launcher, "s1"], [32, 31, 30, "node srv.js", "s1"]],
                    { 32: [3000] },
                );
                expect(stops(found)).toEqual([31]);
                expect(found.serverCommands).toEqual([command(30, 32)]);
            });
        }
    });

    it("lets a chat run inside a dev app", () => {
        const found = scanChat(
            [
                zsh(30),
                [31, 30, 30, "/x/taskflow-backend", "s1"],
                [32, 31, 32, "claude --verbose", "s2"],
            ],
            { 31: [3847] },
        );
        expect(found.serverCommands).toEqual([command(30, 31)]);
    });

    describe("with an agent that npm installed", () => {
        // `node …/bin/codex` starts the real program in its own group.
        const launchedBy = (cli: string) =>
            scan(
                [
                    backend,
                    [20, BACKEND, 20, "node /Users/me/.bun/bin/codex app-server", "s1"],
                    [21, 20, 20, cli, "s1"],
                    [31, 21, 31, "python3 -m http.server 3000", "s1"],
                ],
                { 31: [3000] },
            );

        it("finds the command below the real program", () => {
            const found = launchedBy("/x/codex-darwin-arm64/bin/codex app-server");
            expect(pids(found)).toEqual([31]);
            expect(found.serverCommands).toEqual([command(31, 31)]);
        });

        it("doesn't take the command of another agent's CLI in the group for the chat's own", () => {
            const found = launchedBy("/x/bin/claude mcp serve");
            expect(pids(found)).toEqual([31]);
            expect(found.serverCommands).toEqual([]);
        });
    });

    it("leaves out the backend itself when an agent started it", () => {
        const found = scan(
            [
                [9, 1, 9, "bun run dev", "outer"],
                [BACKEND, 9, 9, "bun src/index.ts", "outer"],
                agent,
            ],
            { [BACKEND]: [3847] },
        );
        expect(found.candidates).not.toContain(BACKEND);
        expect(found.servers).toEqual([]);
    });

    it("needs a command of its own below the agent", () => {
        // A shell in the agent's own group holds the command: nothing says where it begins.
        const found = scanChat(
            [
                [30, 20, 20, ["/bin/sh", "-c", "wrapper"], HIDDEN],
                [31, 30, 31, "node server.js", "s1"],
            ],
            { 31: [3000] },
        );
        expect(pids(found)).toEqual([31]);
        expect(found.serverCommands).toEqual([]);
    });
});
