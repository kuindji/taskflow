import { describe, expect, it } from "bun:test";
import { readListeningPorts, readWorkingDirs } from "../../src/services/listening-ports";
import type { CommandRunner } from "../../src/services/process-stopper";
import { expectRejects } from "../expect-rejects";

const CONTROL_PID = 1;
const PORT_CONTROL = "p1\nf3\nn*:1\n";
const FOLDER_CONTROL = "p1\nfcwd\nn/\n";

function fakeRun(stdout: string, exitCode = 0) {
    const commands: string[][] = [];
    const run: CommandRunner = (command) => {
        commands.push(command);
        return Promise.resolve({ exitCode, stdout });
    };
    return { run, commands };
}

/** On a busy machine lsof itself can take longer than a command may. */
const REAL_LSOF = { retry: 3, timeout: 15_000 };

const failingRun: CommandRunner = () => Promise.reject(new Error("timed out"));

describe("readListeningPorts", () => {
    it("gives each process its ports once, in ascending order", async () => {
        const output = "p78631\nf20\nn127.0.0.1:9000\nf21\nn*:8086\nf22\nn[::1]:8086\n";
        const { run, commands } = fakeRun(PORT_CONTROL + output);
        expect(await readListeningPorts([78631], run, CONTROL_PID)).toEqual(
            new Map([[78631, [8086, 9000]]]),
        );
        expect(commands).toHaveLength(1);
        expect(commands[0]).toContain("78631,1");
        expect(commands[0]).toContain("-sTCP:LISTEN");
    });

    it("reads several processes", async () => {
        const { run } = fakeRun(`p5\nf3\nn*:3000\n${PORT_CONTROL}p6\nf3\nn*:4000\n`);
        expect(await readListeningPorts([5, 6], run, CONTROL_PID)).toEqual(
            new Map([
                [5, [3000]],
                [6, [4000]],
            ]),
        );
    });

    it("takes exit code 1 with the control record as an answer", async () => {
        const { run } = fakeRun(PORT_CONTROL, 1);
        expect(await readListeningPorts([5], run, CONTROL_PID)).toEqual(new Map());
    });

    it("keeps the control process when it was asked for", async () => {
        const { run, commands } = fakeRun(PORT_CONTROL);
        expect(await readListeningPorts([CONTROL_PID], run, CONTROL_PID)).toEqual(
            new Map([[CONTROL_PID, [1]]]),
        );
        expect(commands[0]).toContain("1");
        expect(commands[0]).not.toContain("1,1");
    });

    it("rejects an answer without the control record", async () => {
        for (const exitCode of [0, 1]) {
            const { run } = fakeRun("p5\nf3\nn*:3000\n", exitCode);
            await expectRejects(
                readListeningPorts([5], run, CONTROL_PID),
                "Could not read listening ports",
            );
        }
    });

    it("rejects any other exit code", async () => {
        const { run } = fakeRun(PORT_CONTROL, 2);
        await expectRejects(
            readListeningPorts([5], run, CONTROL_PID),
            "Could not read listening ports",
        );
    });

    it("rejects when the command can't run", async () => {
        await expectRejects(readListeningPorts([5], failingRun, CONTROL_PID), "timed out");
    });

    it("asks nothing for no pids", async () => {
        const { run, commands } = fakeRun(PORT_CONTROL);
        expect(await readListeningPorts([], run, CONTROL_PID)).toEqual(new Map());
        expect(commands).toEqual([]);
    });

    it.if(process.platform === "darwin")(
        "finds a real server",
        async () => {
            const server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
            try {
                const ports = await readListeningPorts([process.pid]);
                expect(ports.get(process.pid)).toContain(Number(server.port));
            } finally {
                await server.stop(true);
            }
        },
        REAL_LSOF,
    );
});

describe("readWorkingDirs", () => {
    it("reads folders with spaces in their names", async () => {
        const { run, commands } = fakeRun(`${FOLDER_CONTROL}p5\nfcwd\nn/Users/me/my app\n`);
        expect(await readWorkingDirs([5], run, CONTROL_PID)).toEqual(
            new Map([[5, "/Users/me/my app"]]),
        );
        expect(commands[0]).toContain("cwd");
        expect(commands[0]).not.toContain("-iTCP");
    });

    it("restores the characters lsof escapes", async () => {
        const { run } = fakeRun(`${FOLDER_CONTROL}p5\nfcwd\nn/p/caf\\xc3\\xa9\\\\x20\n`);
        expect(await readWorkingDirs([5], run, CONTROL_PID)).toEqual(
            new Map([[5, "/p/caf\u00e9\\x20"]]),
        );
    });

    it("rejects an answer without the control record", async () => {
        const { run } = fakeRun("p5\nfcwd\nn/Users/me\n");
        await expectRejects(
            readWorkingDirs([5], run, CONTROL_PID),
            "Could not read working folders",
        );
    });

    it("asks nothing for no pids", async () => {
        const { run, commands } = fakeRun(FOLDER_CONTROL);
        expect(await readWorkingDirs([], run, CONTROL_PID)).toEqual(new Map());
        expect(commands).toEqual([]);
    });

    it.if(process.platform === "darwin")(
        "finds this process's own folder",
        async () => {
            expect(await readWorkingDirs([process.pid])).toEqual(
                new Map([[process.pid, process.cwd()]]),
            );
        },
        REAL_LSOF,
    );
});
