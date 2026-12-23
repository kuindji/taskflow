import { describe, expect, test } from "bun:test";
import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { parsePortHandshake, type Project, type RestartWaitStatus } from "@taskflow/shared";
import type { RestartResumeList } from "../src/services/restart-resume-file";
import acpFixtures from "../src/services/sdk/__tests__/fixtures/acp-agents.json";

/**
 * An agent CLI whose turns end at once, except for a prompt that says "wait here". It notes
 * each prompt in `prompts.log` in its folder.
 */
const FAKE_KIMI = `#!${process.execPath}
import { appendFileSync } from "fs";
if (process.argv.includes("--version")) {
    console.log("${acpFixtures.agents.kimi.cliVersion}");
    process.exit(0);
}
const results = {
    initialize: ${JSON.stringify(acpFixtures.agents.kimi.initializeResult)},
    "session/new": ${JSON.stringify(acpFixtures.agents.kimi.newSessionResult)},
    "session/set_config_option": {
        configOptions: ${JSON.stringify(acpFixtures.agents.kimi.newSessionResult.configOptions)},
    },
    "session/prompt": { stopReason: "end_turn" },
};
for await (const line of console) {
    if (!line.trim()) continue;
    const { id, method, params } = JSON.parse(line);
    const text = method === "session/prompt" ? JSON.stringify(params.prompt) : "";
    if (text) appendFileSync(import.meta.dir + "/prompts.log", text + "\\n");
    if (id === undefined || text.includes("wait here")) continue;
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? {} }));
}
`;

interface Backend {
    projectPath: string;
    listFile: string;
    promptsFile: string;
    call: (method: string, path: string, body?: unknown) => Promise<Response>;
    exited: Promise<number>;
}

/**
 * Runs the real backend on its own config folder with a fake Kimi CLI, once for each of
 * `runs`; the next one starts when the one before has exited.
 */
async function withBackend(
    runs: ((backend: Backend) => Promise<void>)[],
    prepare?: (listFile: string) => Promise<void>,
): Promise<void> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "taskflow-restart-")));
    const configDir = join(root, "config");
    const projectPath = join(root, "project");
    const portFile = join(root, "port");
    const listFile = join(configDir, "restart-resume-dev-restart-test.json");
    // The first folder on every PATH the backend builds.
    await mkdir(join(configDir, "bin"), { recursive: true });
    await writeFile(join(configDir, "bin", "kimi"), FAKE_KIMI, { mode: 0o755 });
    await mkdir(projectPath);
    await mkdir(join(root, "home"));
    await prepare?.(listFile);
    let proc: Bun.Subprocess | undefined;
    try {
        for (const run of runs) {
            await rm(portFile, { force: true });
            proc = Bun.spawn([process.execPath, "run", "src/index.ts"], {
                cwd: join(import.meta.dir, ".."),
                env: {
                    ...process.env,
                    HOME: join(root, "home"),
                    SHELL: "/bin/sh",
                    TASKFLOW_CONFIG_DIR: configDir,
                    TASKFLOW_DEV_BRANCH: "restart-test",
                    TASKFLOW_PORT_FILE: portFile,
                },
                stdout: "ignore",
                stderr: "ignore",
            });
            const deadline = Date.now() + 15_000;
            while (!existsSync(portFile) && Date.now() < deadline) await Bun.sleep(25);
            const handshake = parsePortHandshake(await readFile(portFile, "utf-8"));
            if (!handshake) throw new Error("The backend didn't start");
            await run({
                projectPath,
                listFile,
                promptsFile: join(configDir, "bin", "prompts.log"),
                exited: proc.exited,
                call: (method, path, body) =>
                    fetch(`http://127.0.0.1:${handshake.port}${path}`, {
                        method,
                        headers: { Authorization: `Bearer ${handshake.token}` },
                        ...(body !== undefined && { body: JSON.stringify(body) }),
                    }),
            });
        }
    } finally {
        proc?.kill("SIGKILL");
        await proc?.exited;
        await rm(root, { recursive: true, force: true });
    }
}

describe.skipIf(process.platform === "win32")("restarting the real backend", () => {
    test.concurrent(
        "a commit saves the live chats and ends the process, and the next start brings them back",
        async () => {
            let chatIds: string[] = [];
            const restart = async ({ call, projectPath, listFile, exited }: Backend) => {
                const added = await call("POST", "/api/projects", { name: "p", path: projectPath });
                expect(added.status).toBe(201);
                const { id: projectId } = (await added.json()) as { id: string };
                const start = async (prompt?: string) => {
                    // With a name of its own, no real agent is asked for one.
                    const label = "Kimi";
                    const body = { projectId, type: "kimi", mode: "sdk", label, prompt };
                    const res = await call("POST", "/api/sessions", body);
                    expect(res.status).toBe(201);
                    return ((await res.json()) as { sessionId: string }).sessionId;
                };
                const [idle, busy] = [await start(), await start("wait here")];
                chatIds = [idle, busy];

                const send = (body: Record<string, unknown>) =>
                    call("POST", "/api/system/restart", { waitId: "w1", ...body });
                let status = (await (await send({ action: "wait" })).json()) as RestartWaitStatus;
                const deadline = Date.now() + 5_000;
                // Looking whether the busy chat needs a name takes a moment, too.
                const isSettled = () =>
                    status.blockers.length === 1 && status.blockers[0]?.since !== null;
                while (!isSettled() && Date.now() < deadline) {
                    await Bun.sleep(25);
                    status = (await (
                        await call("GET", "/api/system/restart")
                    ).json()) as RestartWaitStatus;
                }
                expect(status).toMatchObject({
                    waiting: true,
                    totalChats: 2,
                    blockers: [{ kind: "chat", sessionId: busy, state: "working" }],
                });
                expect((await send({ action: "commit" })).status).toBe(409);

                const committed = await send({ action: "commit", force: true });
                expect(committed.status).toBe(200);
                expect(await committed.json()).toEqual({ outcome: "committed" });
                // The desktop app's quit may still arrive, or find the server gone.
                await call("POST", "/api/system/shutdown").catch(() => undefined);
                expect(await exited).toBe(0);

                const list = JSON.parse(await readFile(listFile, "utf-8")) as RestartResumeList;
                expect(list.entries.map((e) => [e.sessionId, e.cutOff])).toEqual([
                    [idle, false],
                    [busy, true],
                ]);
                expect(existsSync(`${listFile}.pending`)).toBe(false);
            };
            const comeBack = async ({ call, listFile, promptsFile }: Backend) => {
                const deadline = Date.now() + 15_000;
                while (existsSync(listFile) && Date.now() < deadline) await Bun.sleep(25);
                expect(existsSync(listFile)).toBe(false);

                const res = await call("GET", "/api/projects");
                const { projects } = (await res.json()) as { projects: Project[] };
                expect(projects[0]?.sessions.map((s) => [s.id, s.state])).toEqual(
                    chatIds.map((id) => [id, "live"]),
                );
                // The agent notes it a moment after Taskflow has sent it.
                const readPrompts = async () =>
                    (await readFile(promptsFile, "utf-8")).trim().split("\n");
                let prompts = await readPrompts();
                while (prompts.length < 2 && Date.now() < deadline) {
                    await Bun.sleep(25);
                    prompts = await readPrompts();
                }
                expect(prompts).toHaveLength(2);
                expect(prompts[1]).toContain("Taskflow restarted and stopped you partway through.");
                const notifications = await call("GET", "/api/notifications");
                expect(await notifications.json()).toEqual({ notifications: [] });
            };
            await withBackend([restart, comeBack]);
        },
        60_000,
    );

    test.concurrent(
        "an ordinary shutdown leaves no list, even one from before",
        async () => {
            const older = JSON.stringify({ id: "older", entries: [], reports: [] });
            await withBackend(
                [
                    async ({ call, listFile, exited }) => {
                        expect(existsSync(`${listFile}.pending`)).toBe(false);
                        expect((await call("POST", "/api/system/shutdown")).status).toBe(202);
                        expect(await exited).toBe(0);
                        expect(existsSync(listFile)).toBe(false);
                    },
                ],
                async (listFile) => {
                    await writeFile(listFile, older);
                    await writeFile(`${listFile}.pending`, older);
                },
            );
        },
        40_000,
    );
});
