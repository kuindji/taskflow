import { describe, expect, it } from "bun:test";
import { darwinProcessTable } from "../../src/services/darwin-process-table";

type Child = ReturnType<typeof start>;

function start(command: string[], env: Record<string, string> = {}) {
    return Bun.spawn(command, { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

async function stop(child: Child): Promise<void> {
    child.kill("SIGKILL");
    await child.exited;
}

const idleScript = [process.execPath, "-e", "setInterval(() => {}, 1000)"];

describe.if(process.platform === "darwin")("launch", () => {
    it("reads arguments and environment", async () => {
        const child = start([...idleScript, "", "two words"], {
            TASKFLOW_SESSION_ID: "s-1",
            EMPTY: "",
        });
        try {
            const launch = darwinProcessTable.launch(child.pid);
            expect(launch?.argv).toEqual([...idleScript, "", "two words"]);
            expect(launch?.env).toContain("TASKFLOW_SESSION_ID=s-1");
            expect(launch?.env).toContain("EMPTY=");
        } finally {
            await stop(child);
        }
    });

    it("an assignment in the arguments is not environment", async () => {
        const child = start([...idleScript, "TASKFLOW_SESSION_ID=fake"], { OTHER: "1" });
        try {
            const launch = darwinProcessTable.launch(child.pid);
            expect(launch?.argv.at(-1)).toBe("TASKFLOW_SESSION_ID=fake");
            expect(launch?.env.some((entry) => entry.startsWith("TASKFLOW_SESSION_ID="))).toBe(
                false,
            );
        } finally {
            await stop(child);
        }
    });

    it("Apple's shells show arguments and no environment", async () => {
        const child = start(["/bin/sh", "-c", "sleep 30; true"], { TASKFLOW_SESSION_ID: "s-1" });
        try {
            const launch = darwinProcessTable.launch(child.pid);
            expect(launch?.argv[0]).toBe("/bin/sh");
            expect(launch?.env).toEqual([]);
        } finally {
            await stop(child);
        }
    });

    it("null for a pid that has exited", async () => {
        const child = start(["/usr/bin/true"]);
        await child.exited;
        expect(darwinProcessTable.launch(child.pid)).toBeNull();
    });
});
