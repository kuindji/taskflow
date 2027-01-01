import { expect, test } from "bun:test";
import { spawn } from "child_process";
import { withAppPriority } from "./backend-priority";

test("other systems start the backend directly", () => {
    const command = { binary: "bun", args: ["run", "index.ts"] };
    expect(withAppPriority(command, "linux")).toEqual(command);
    expect(withAppPriority(command, "win32")).toEqual(command);
});

test.skipIf(process.platform !== "darwin")(
    "on macOS the backend is ahead of what it starts, and keeps its process id and exit code",
    async () => {
        const script = `
            const priority = async (pid) =>
                Number(await new Response(Bun.spawn(["/bin/ps", "-o", "pri=", "-p", String(pid)]).stdout).text());
            const agent = Bun.spawn(["/bin/sleep", "5"], { detached: true });
            console.log(JSON.stringify({
                pid: process.pid,
                own: await priority(process.pid),
                agent: await priority(agent.pid),
            }));
            agent.kill();
            process.exit(7);
        `;
        const { binary, args } = withAppPriority({
            binary: process.execPath,
            args: ["-e", script],
        });
        const child = spawn(binary, args, { stdio: ["ignore", "pipe", "inherit"] });
        let output = "";
        child.stdout.on("data", (data: Buffer) => (output += data.toString()));
        const exitCode = await new Promise((resolve) => child.once("close", resolve));

        const result = JSON.parse(output) as { pid: number; own: number; agent: number };
        expect(exitCode).toBe(7);
        expect(result.pid).toBe(child.pid ?? -1);
        expect(result.own).toBeGreaterThan(result.agent);
    },
);
