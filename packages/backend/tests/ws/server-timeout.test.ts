import { afterAll, expect, it } from "bun:test";
import { ApiRouter } from "../../src/api/router";
import { Router } from "../../src/ws/router";
import { createServer } from "../../src/ws/server";

const TOKEN = "test-token";
const cleanups: (() => void)[] = [];

afterAll(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

it.concurrent.each([
    // Worktree cleanup runs before the reply.
    ["DELETE", "/api/tasks/t1"],
    // So does the worktree's init command.
    ["POST", "/api/projects/p1/tasks"],
    // An agent invents the name first.
    ["POST", "/api/schedules"],
    ["POST", "/api/sessions/s1/resume"],
])(
    "%s %s outlasts the default HTTP idle timeout",
    async (method, path) => {
        const apiRouter = new ApiRouter();
        // Bun drops a request idle for 10 s, checked coarsely.
        apiRouter.register(method, path, async () => {
            await Bun.sleep(15_000);
            return Response.json({ success: true });
        });
        const running = await createServer(
            new Router(),
            0,
            apiRouter,
            undefined,
            {
                token: TOKEN,
                allowedOrigins: new Set(),
            },
            { instanceId: "main", backendUid: "uid123" },
        ).start();
        cleanups.push(() => running.stop());

        // curl, as the sh CLI uses it; Bun's own fetch hides the dropped reply.
        const curl = Bun.spawn(
            [
                "curl",
                "-sS",
                "-X",
                method,
                "-H",
                `Authorization: Bearer ${TOKEN}`,
                "-w",
                "\n%{http_code}",
                `http://127.0.0.1:${running.port}${path}`,
            ],
            { stdout: "pipe", stderr: "pipe" },
        );
        const output = await new Response(curl.stdout).text();

        expect(output).toBe('{"success":true}\n200');
    },
    25_000,
);
