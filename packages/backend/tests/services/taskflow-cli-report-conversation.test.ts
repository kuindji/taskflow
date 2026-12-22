import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { ensureCliScript } from "../../src/services/internal-agent-skill";

const binPath = join(import.meta.dir, "../../src/services/taskflow-cli-bin.ts");

// Claude runs this as a hook: what it prints goes into the chat's context, and a
// failure must not disturb the chat.
describe("taskflow-cli session report-conversation", () => {
    let cliDir: string;
    let server: ReturnType<typeof Bun.serve> | null = null;

    beforeAll(async () => {
        cliDir = await mkdtemp(join(tmpdir(), "taskflow-cli-report-"));
        await ensureCliScript(cliDir);
    });
    afterAll(() => rm(cliDir, { recursive: true, force: true }));
    afterEach(() => {
        void server?.stop(true);
        server = null;
    });

    const commands = {
        script: () => [join(cliDir, "taskflow-cli")],
        binary: () => ["bun", binPath],
    };

    async function report(command: string[], input: string, env: Record<string, string>) {
        const proc = Bun.spawn([...command, "session", "report-conversation"], {
            stdin: new Blob([input]),
            stdout: "pipe",
            stderr: "pipe",
            env: {
                ...process.env,
                TASKFLOW_API_TOKEN: "secret",
                TASKFLOW_SESSION_ID: "s1",
                TASKFLOW_LAUNCH_ID: "launch-1",
                TASKFLOW_TASK_ID: "t1",
                ...env,
            },
        });
        const [stdout, stderr, status] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ]);
        return { stdout, stderr, status };
    }

    const silent = { stdout: "", stderr: "", status: 0 };

    it("binary: gives up after two seconds when its input never ends", async () => {
        const proc = Bun.spawn([...commands.binary(), "session", "report-conversation"], {
            stdin: "pipe",
            env: {
                ...process.env,
                TASKFLOW_API_URL: "http://127.0.0.1:9",
                TASKFLOW_SESSION_ID: "s1",
            },
        });
        const status = await Promise.race([proc.exited, Bun.sleep(4_000)]);
        proc.kill();
        expect(status).toBe(0);
    });

    for (const [name, command] of Object.entries(commands)) {
        it(`${name}: posts what the hook got, unchanged, in one request`, async () => {
            const requests: Array<Record<string, string | null>> = [];
            server = Bun.serve({
                port: 0,
                async fetch(req) {
                    requests.push({
                        method: req.method,
                        path: new URL(req.url).pathname,
                        authorization: req.headers.get("authorization"),
                        launch: req.headers.get("x-taskflow-launch"),
                        body: await req.text(),
                    });
                    return new Response("not for Claude");
                },
            });
            const input = JSON.stringify({
                hook_event_name: "UserPromptSubmit",
                // Larger than a command line may be.
                prompt: `"quotes" $HOME \\n \n é ${"x".repeat(1_500_000)}`,
            });
            const TASKFLOW_API_URL = `http://127.0.0.1:${server.port}`;
            expect(await report(command(), `${input}\n`, { TASKFLOW_API_URL })).toEqual(silent);
            expect(requests).toHaveLength(1);
            expect(requests[0]).toEqual({
                method: "POST",
                path: "/api/sessions/s1/conversation",
                authorization: "Bearer secret",
                launch: "launch-1",
                body: `${input}\n`,
            });
        });

        it(`${name}: stays silent when the backend refuses, is down or is not known`, async () => {
            server = Bun.serve({
                port: 0,
                fetch: () => Response.json({ error: "Session not found" }, { status: 404 }),
            });
            const url = `http://127.0.0.1:${server.port}`;
            const results = await Promise.all([
                report(command(), "{}", { TASKFLOW_API_URL: url }),
                // Nothing listens on the discard port.
                report(command(), "{}", { TASKFLOW_API_URL: "http://127.0.0.1:9" }),
                report(command(), "{}", { TASKFLOW_API_URL: "" }),
                report(command(), "{}", { TASKFLOW_API_URL: url, TASKFLOW_SESSION_ID: "" }),
            ]);
            expect(results).toEqual([silent, silent, silent, silent]);
        });

        it(`${name}: gives up after two seconds`, async () => {
            server = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise(() => {}) });
            const startedAt = Date.now();
            const url = `http://127.0.0.1:${server.port}`;
            expect(await report(command(), "{}", { TASKFLOW_API_URL: url })).toEqual(silent);
            expect(Date.now() - startedAt).toBeLessThan(4_000);
        });
    }
});
