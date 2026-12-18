import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "path";

interface CapturedRequest {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: unknown;
}

const CLI_SH = join(import.meta.dir, "../../src/services/taskflow-cli.sh");
const CLI_TS = join(import.meta.dir, "../../src/services/taskflow-cli-bin.ts");

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
const requests: CapturedRequest[] = [];
let nextResponse: { status: number; body: unknown } = { status: 200, body: { ok: true } };

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const url = new URL(req.url);
            const rawText = await req.text();
            let parsed: unknown = null;
            if (rawText) {
                try {
                    parsed = JSON.parse(rawText);
                } catch {
                    parsed = rawText;
                }
            }
            requests.push({
                method: req.method,
                path: `${url.pathname}${url.search}`,
                headers: {
                    authorization: req.headers.get("authorization") ?? "",
                    taskId: req.headers.get("x-taskflow-task-id") ?? "",
                    projectId: req.headers.get("x-taskflow-project-id") ?? "",
                },
                body: parsed,
            });
            return new Response(JSON.stringify(nextResponse.body), {
                status: nextResponse.status,
                headers: { "content-type": "application/json" },
            });
        },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
    void server.stop(true);
});

beforeEach(() => {
    requests.length = 0;
    nextResponse = { status: 200, body: { ok: true } };
});

async function runCli(
    kind: "sh" | "ts",
    args: string[],
    envExtra: Record<string, string> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const cmd = kind === "sh" ? ["sh", CLI_SH, ...args] : [process.execPath, CLI_TS, ...args];
    const proc = Bun.spawn(cmd, {
        stdout: "pipe",
        stderr: "pipe",
        env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            TASKFLOW_API_URL: baseUrl,
            TASKFLOW_API_TOKEN: "test-tok",
            TASKFLOW_TASK_ID: "task-123",
            TASKFLOW_PROJECT_ID: "proj-456",
            ...envExtra,
        },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ]);
    return { exitCode, stdout, stderr };
}

for (const kind of ["sh", "ts"] as const) {
    describe(`taskflow-cli (${kind}) sim contract`, () => {
        test("sim devices supports unfiltered, --ios, and --android", async () => {
            nextResponse = { status: 200, body: { devices: [] } };
            const r1 = await runCli(kind, ["sim", "devices"]);
            expect(r1.exitCode).toBe(0);
            expect(requests[0]?.path).toBe("/api/sim/devices");

            const r2 = await runCli(kind, ["sim", "devices", "--ios"]);
            expect(r2.exitCode).toBe(0);
            expect(requests[1]?.path).toBe("/api/sim/devices?platform=ios");

            const r3 = await runCli(kind, ["sim", "devices", "--android"]);
            expect(r3.exitCode).toBe(0);
            expect(requests[2]?.path).toBe("/api/sim/devices?platform=android");
        });

        test("sim open posts platform, device, label, scope and context headers", async () => {
            nextResponse = {
                status: 201,
                body: { tab: { id: "sim-1", platform: "ios", deviceId: "UDID-1" } },
            };
            const res = await runCli(kind, [
                "sim",
                "open",
                "--ios",
                "iPhone 18",
                "--label",
                "QA Phone",
                "--project",
            ]);
            expect(res.exitCode).toBe(0);
            expect(res.stderr).toBe("");
            expect(JSON.parse(res.stdout)).toEqual({
                tab: { id: "sim-1", platform: "ios", deviceId: "UDID-1" },
            });
            expect(requests[0]).toMatchObject({
                method: "POST",
                path: "/api/sim/tabs",
                body: {
                    platform: "ios",
                    device: "iPhone 18",
                    label: "QA Phone",
                    scope: "project",
                },
                headers: {
                    authorization: "Bearer test-tok",
                    taskId: "task-123",
                    projectId: "proj-456",
                },
            });

            const resAndroid = await runCli(kind, ["sim", "open", "--android", "Pixel_9", "--master"]);
            expect(resAndroid.exitCode).toBe(0);
            expect(requests[1]?.body).toEqual({
                platform: "android",
                device: "Pixel_9",
                scope: "master",
            });
        });

        test("sim list and sim close target the expected endpoints", async () => {
            const listRes = await runCli(kind, ["sim", "list", "--master"]);
            expect(listRes.exitCode).toBe(0);
            expect(requests[0]?.method).toBe("GET");
            expect(requests[0]?.path).toBe("/api/sim/tabs?scope=master");

            const closeRes = await runCli(kind, ["sim", "close", "sim-tab-9"]);
            expect(closeRes.exitCode).toBe(0);
            expect(requests[1]?.method).toBe("DELETE");
            expect(requests[1]?.path).toBe("/api/sim/tabs/sim-tab-9");
        });

        test("writes API error bodies to stderr with empty stdout and exits 1", async () => {
            nextResponse = { status: 409, body: { error: "Simulator already open in tab sim-1" } };
            const res = await runCli(kind, ["sim", "open", "--ios", "UDID-1"]);
            expect(res.exitCode).toBe(1);
            expect(res.stdout).toBe("");
            expect(res.stderr).toContain("409");
            expect(res.stderr).toContain("Simulator already open in tab sim-1");
        });

        test("rejects invalid arguments with usage on stderr and no API call", async () => {
            const badCases: string[][] = [
                ["sim"],
                ["sim", "devices", "--ios", "--android"],
                ["sim", "open"],
                ["sim", "open", "--ios", "A", "--android", "B"],
                ["sim", "open", "--ios"],
                ["sim", "open", "--ios", "A", "--project", "--master"],
                ["sim", "close"],
                ["sim", "close", "a", "b"],
            ];
            for (const args of badCases) {
                const res = await runCli(kind, args);
                expect(res.exitCode).toBe(1);
                expect(res.stdout).toBe("");
                expect(res.stderr).toContain("Usage: taskflow-cli sim");
            }
            expect(requests).toHaveLength(0);
        });
    });
}
