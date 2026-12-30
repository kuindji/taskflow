import { describe, it, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";

const isWindows = process.platform === "win32";
const testShell = isWindows ? (process.env.COMSPEC ?? "cmd.exe") : "/bin/sh";
import { createBranchService } from "../../src/services/branch-service";
import { createPtyViewers } from "../../src/services/terminal-viewers";
import { registerSessionHandlers } from "../../src/handlers/session";
import { registerTaskHandlers } from "../../src/handlers/task";
import { registerProjectHandlers } from "../../src/handlers/project";
import { NO_CONVERSATIONS } from "../fake-sdk";
import { TestRouter } from "../test-router";
import { TaskStore } from "../../src/services/task-store";
import { createSessionLifecycle } from "../../src/services/session-lifecycle";
import { mkdtemp, mkdir, readFile, rm, realpath, stat } from "fs/promises";
import { join } from "path";
import { homedir, tmpdir } from "os";
import { MSG } from "@taskflow/shared";
import type { CodexModelsResponse, PiModelsResponse, SessionRef } from "@taskflow/shared";
import { GitService } from "../../src/services/git-service";
import { TrayStateTracker } from "../../src/services/tray-state-tracker";
import { SettingsStore } from "../../src/services/settings-store";
import { config } from "../../src/config";
import { inheritedAgentHome } from "../../src/services/agent-accounts";
import { fetchPiModels } from "../../src/services/runtime-detector";
import { expectRejects } from "../expect-rejects";

class FakePtyManager {
    private nextId = 0;
    private sessions = new Map<
        string,
        { onData: (data: string, sequence: number) => void; onExit: (exitCode: number) => void }
    >();
    private sequenceBySession = new Map<string, number>();
    closed: string[] = [];
    spawns: Array<{
        id: string;
        cwd?: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        initialOutput?: string;
        startSequence?: number;
        cols?: number;
        rows?: number;
    }> = [];

    spawn(options: {
        id?: string;
        cwd?: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        initialOutput?: string;
        startSequence?: number;
        cols?: number;
        rows?: number;
        onData: (data: string, sequence: number) => void;
        onExit: (exitCode: number) => void;
    }): string {
        const id = options.id ?? `session-${(this.nextId += 1)}`;
        this.sessions.set(id, options);
        this.sequenceBySession.set(id, 0);
        this.spawns.push({
            id,
            cwd: options.cwd,
            command: options.command,
            args: options.args,
            env: options.env,
            initialOutput: options.initialOutput,
            startSequence: options.startSequence,
            cols: options.cols,
            rows: options.rows,
        });
        return id;
    }

    write(): void {}

    resize(): void {}

    isExiting(): boolean {
        return false;
    }

    has(id: string): boolean {
        return this.sessions.has(id);
    }

    emit(id: string, data: string): void {
        const session = this.sessions.get(id);
        if (!session) return;
        const sequence = (this.sequenceBySession.get(id) ?? 0) + 1;
        this.sequenceBySession.set(id, sequence);
        session.onData(data, sequence);
    }

    close(id: string): void {
        this.closed.push(id);
        const session = this.sessions.get(id);
        this.sessions.delete(id);
        this.sequenceBySession.delete(id);
        session?.onExit(0);
    }

    async getSnapshot(id: string): Promise<{ snapshot: string | null; lastSequence: number }> {
        const session = this.sessions.get(id);
        if (!session) return { snapshot: null, lastSequence: 0 };
        return {
            snapshot: `[snapshot:${id}]`,
            lastSequence: this.sequenceBySession.get(id) ?? 0,
        };
    }
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 1000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error("waitFor timed out");
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

describe("session handlers", () => {
    let router: TestRouter;
    let store: TaskStore;
    let tempDir: string;
    let projectId: string;
    let ptyManager: FakePtyManager;
    let events: { type: string; payload: unknown }[];
    let discoveryHomes: Array<string | undefined>;
    let settingsStore: SettingsStore;
    let piInventory: PiModelsResponse;
    let codexInventory: CodexModelsResponse;
    let piProbes: Array<{ env?: Record<string, string | undefined>; cwd?: string }>;
    let sessionLifecycle: ReturnType<typeof createSessionLifecycle>;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-session-test-"));
        tempDir = await realpath(tempDir);
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await store.init();
        router = new TestRouter();
        ptyManager = new FakePtyManager();
        events = [];
        discoveryHomes = [];
        piProbes = [];
        codexInventory = { models: [], account: { state: "unknown" } };
        piInventory = {
            models: [
                {
                    provider: "custom",
                    id: "effective",
                    contextWindow: "128K",
                    maxOutput: "64K",
                    supportsThinking: true,
                    supportsImages: false,
                    supportsXhigh: false,
                },
            ],
            defaultModel: "custom/effective",
        };

        registerProjectHandlers(router, store, new GitService(), { closeForOwner: async () => {} });
        registerTaskHandlers({
            branches: createBranchService({ taskStore: store }),
            browserTabService: { closeForOwner: async () => {} },
            router,
            store,
            gitService: new GitService(),
            closeSession: (sessionId) => {
                ptyManager.close(sessionId);
            },
        });
        settingsStore = new SettingsStore(join(tempDir, "settings.json"));
        // These tests watch the terminal processes that CLI sessions start.
        await settingsStore.update({ general: { defaultSessionMode: "cli" } });
        sessionLifecycle = createSessionLifecycle({
            discoverPiModels: async (context) => {
                piProbes.push(context ?? {});
                return piInventory;
            },
            discoverCodexModels: async () => codexInventory,
            apiToken: "test-token",
            ptyManager: ptyManager as never,
            taskStore: store,
            settingsStore,
            broadcast: (event) => {
                events.push(event);
            },
            getPort: () => 0,
            detectedEditors: [],
            trayStateTracker: new TrayStateTracker(),
            nativeSessionDiscovery: {
                ...NO_CONVERSATIONS,
                acquire: async (_type, homeDir) => {
                    discoveryHomes.push(homeDir);
                    return async () => {};
                },
            },
        });
        registerSessionHandlers({
            systemShellPath: null,
            router,
            ptyManager: ptyManager as never,
            terminalViewers: createPtyViewers(ptyManager as never, () => {}),
            taskStore: store,
            sessionLifecycle,
        });

        const projectDir = join(tempDir, "project");
        await mkdir(projectDir, { recursive: true });
        const project = await store.addProject({ name: "project", path: projectDir });
        projectId = project.id;
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it.each(["project", "task", "scheduled"] as const)(
        "unarchives a project when a %s agent starts and broadcasts its visibility",
        async (scope) => {
            await store.updateProject(projectId, { hidden: true });
            const task =
                scope === "task"
                    ? await store.createTask({ projectId, title: "Fix error", description: "" })
                    : null;

            const sessionId = await sessionLifecycle.createSession({
                owner: task ? { taskId: task.id } : { projectId },
                type: "claude",
                internal: scope === "scheduled",
            });

            expect((await store.getProject(projectId))?.hidden).toBe(false);
            expect(events).toContainEqual({
                type: MSG.PROJECT_UPDATED,
                payload: expect.objectContaining({ id: projectId, hidden: false }),
            });
            if (task) {
                expect(
                    (await store.getTask(task.id))?.sessions.map((session) => session.id),
                ).toEqual([sessionId]);
            } else {
                expect((await store.getProject(projectId))?.sessions).toHaveLength(
                    scope === "scheduled" ? 0 : 1,
                );
            }
        },
    );

    it("keeps a project archived when an agent fails to spawn", async () => {
        await store.updateProject(projectId, { hidden: true });
        const spawn = spyOn(ptyManager, "spawn").mockImplementation(() => {
            throw new Error("Agent executable missing");
        });
        try {
            await expectRejects(
                sessionLifecycle.createSession({ owner: { projectId }, type: "claude" }),
                "Agent executable missing",
            );
            expect((await store.getProject(projectId))?.hidden).toBe(true);
            expect(events.filter((event) => event.type === MSG.PROJECT_UPDATED)).toEqual([]);
        } finally {
            spawn.mockRestore();
        }
    });

    it("keeps a project archived when a shell or master agent starts", async () => {
        await store.updateProject(projectId, { hidden: true });
        await sessionLifecycle.createSession({
            owner: { projectId },
            type: "shell",
            shell: testShell,
        });
        await sessionLifecycle.createSession({
            owner: { master: true },
            type: "claude",
            cwd: tempDir,
            internal: true,
        });
        expect((await store.getProject(projectId))?.hidden).toBe(true);
    });

    it("a saved Pi action or schedule sends --thinking high when xhigh is unsupported", async () => {
        const options = {
            type: "pi" as const,
            model: "custom/effective",
            thinking: "xhigh" as const,
            tools: "read,bash",
        };
        const task = await store.createTask({ projectId, title: "Pi", description: "" });
        const id = await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "pi",
            agentOptions: options,
        });
        const spawn = ptyManager.spawns.at(-1)!;
        expect(spawn.args).toContain("high");
        expect(spawn.args).not.toContain("xhigh");
        expect(spawn.args).toContain("read,bash");
        expect(
            (await store.getTask(task.id))?.sessions.find((s) => s.id === id)?.agentOptions,
        ).toEqual({ ...options, thinking: "high" });
        expect(options.thinking).toBe("xhigh");
        expect(piProbes[0].cwd).toBe(spawn.cwd);
        expect(piProbes[0].env?.PATH).toBeTruthy();
        expect(piProbes[0].env?.CLAUDECODE).toBeUndefined();
    });
    it("gives OpenCode the project instructions and the task scope in its instruction file", async () => {
        // Unique per run, so the content-named file is this test's own.
        const rule = `Always run the linter (${tempDir})`;
        await store.updateProject(projectId, { prompt: rule });
        const task = await store.createTask({ projectId, title: "OC", description: "" });
        await sessionLifecycle.createSession({ owner: { taskId: task.id }, type: "opencode" });

        const env = ptyManager.spawns.at(-1)?.env ?? {};
        const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}") as {
            instructions: string[];
        };
        const promptFile = config.instructions[0];
        try {
            const content = await readFile(promptFile, "utf8");
            expect(content).toContain("You are running inside Taskflow application");
            expect(content).toContain("This session is scoped to a specific task.");
            expect(content).toContain(`## Project Instructions\n\n${rule}`);
        } finally {
            await rm(promptFile, { force: true });
        }
    });

    it("gives Antigravity project instructions via AGENTS.md and enforces default manual mode", async () => {
        const rule = `Always run typecheck (${tempDir})`;
        await store.updateProject(projectId, { prompt: rule });
        const task = await store.createTask({ projectId, title: "Agy", description: "" });
        await sessionLifecycle.createSession({ owner: { taskId: task.id }, type: "antigravity" });

        const spawn = ptyManager.spawns.at(-1);
        expect(spawn?.command).toBe("agy");
        const args = spawn?.args ?? [];
        const settingsIdx = args.indexOf("--settings");
        expect(settingsIdx).toBeGreaterThanOrEqual(0);
        expect(JSON.parse(args[settingsIdx + 1])).toEqual({
            agentMode: "",
            enableTerminalSandbox: false,
        });
        expect(args).not.toContain("--mode");
        expect(args).not.toContain("--sandbox");
        expect(args).not.toContain("--remote-control");

        const addDirIdx = args.indexOf("--add-dir");
        expect(addDirIdx).toBeGreaterThanOrEqual(0);
        const promptDir = args[addDirIdx + 1];
        try {
            const content = await readFile(join(promptDir, "AGENTS.md"), "utf8");
            expect(content).toContain("You are running inside Taskflow application");
            expect(content).toContain("This session is scoped to a specific task.");
            expect(content).toContain(`## Project Instructions\n\n${rule}`);
        } finally {
            await rm(promptDir, { recursive: true, force: true });
        }
    });

    it("passes --remote-control to Antigravity when enabled in settings and allows per-session override", async () => {
        await settingsStore.update({ antigravity: { remoteControl: true } });
        const task = await store.createTask({ projectId, title: "Agy RC", description: "" });
        const sessionId = await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "antigravity",
        });

        const spawn = ptyManager.spawns.at(-1);
        expect(spawn?.command).toBe("agy");
        expect(spawn?.args ?? []).toContain("--remote-control");
        const saved = (await store.getTask(task.id))?.sessions.find((s) => s.id === sessionId);
        // Antigravity remoteControl is an agent option, not the dedicated Claude Remote Agent flag.
        expect(saved?.remoteControl).toBeUndefined();

        await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "antigravity",
            agentOptions: { type: "antigravity", remoteControl: false },
        });
        expect(ptyManager.spawns.at(-1)?.args ?? []).not.toContain("--remote-control");
    });

    it("a new Pi session records the session file it was launched on, without discovery", async () => {
        const task = await store.createTask({ projectId, title: "Pi", description: "" });
        const id = await sessionLifecycle.createSession({ owner: { taskId: task.id }, type: "pi" });
        const args = ptyManager.spawns.at(-1)?.args ?? [];
        const sessionFile = args[args.indexOf("--session") + 1];
        const encodedCwd = `--${join(tempDir, "project")
            .replace(/^[/\\]/, "")
            .replace(/[/\\:]/g, "-")}--`;
        expect(sessionFile).toStartWith(join(homedir(), ".pi", "agent", "sessions", encodedCwd));
        expect(sessionFile).toEndWith(".jsonl");
        expect(
            (await store.getTask(task.id))?.sessions.find((s) => s.id === id)?.nativeSessionId,
        ).toBe(sessionFile);
        expect(discoveryHomes).toHaveLength(0);
    });
    it("Pi normalization uses the effective model after session defaults are merged", async () => {
        const settings = await settingsStore.get();
        await settingsStore.update({
            pi: { ...settings.pi, defaultModel: "custom/effective", thinking: "xhigh" },
        });
        piInventory.models[0].supportsXhigh = true;
        const id = await sessionLifecycle.createSession({
            owner: { projectId },
            type: "pi",
            agentOptions: { type: "pi", tools: "read" },
        });
        expect(ptyManager.spawns.at(-1)?.args).toContain("xhigh");
        const session = (await store.getProject(projectId))?.sessions.find((s) => s.id === id);
        expect(session?.agentOptions).toEqual({
            type: "pi",
            model: "custom/effective",
            thinking: "xhigh",
            tools: "read",
        });
        expect(piProbes).toHaveLength(1);
    });
    it("terminal sessions get the auto-compact limit from Settings", async () => {
        await settingsStore.update({
            claude: { autoCompactTokens: 200_000 },
            codex: { autoCompactTokens: 150_000 },
        });
        await sessionLifecycle.createSession({ owner: { projectId }, type: "claude" });
        expect(ptyManager.spawns.at(-1)?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("200000");
        await sessionLifecycle.createSession({ owner: { projectId }, type: "codex" });
        expect(ptyManager.spawns.at(-1)?.args).toContain("model_auto_compact_token_limit=150000");
        expect(ptyManager.spawns.at(-1)?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    });
    it("resumed Pi sessions normalize saved xhigh before building their PTY command", async () => {
        const task = await store.createTask({ projectId, title: "Pi resume", description: "" });
        await store.updateTask(task.id, {
            sessions: [
                {
                    id: "pi-resume",
                    type: "pi",
                    label: "Pi",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "previous",
                    state: "interrupted",
                    cwd: (await store.getProject(projectId))!.path,
                    nativeSessionId: "native-pi",
                    agentOptions: { type: "pi", model: "custom/effective", thinking: "xhigh" },
                },
            ],
        });
        await router.handle(MSG.SESSION_RESUME, { sessionId: "pi-resume" });
        const args = ptyManager.spawns.at(-1)?.args;
        expect(args).toContain("high");
        expect(args).not.toContain("xhigh");
        expect((await store.getTask(task.id))?.sessions[0].agentOptions).toMatchObject({
            thinking: "high",
        });
    });

    it("a Pi probe slower than the launch budget spawns once at 10000 ms and releases the probe", async () => {
        let clock = 0,
            killed = 0,
            ended = 0,
            cancelled = 0;
        let launchDeadline: (() => void) | undefined;
        let probeDeadline: (() => void) | undefined;
        const realTimeout = globalThis.setTimeout;
        const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
            fn: () => void,
            ms?: number,
            ...args: unknown[]
        ) => {
            if (ms === 10000) {
                launchDeadline = fn;
                return realTimeout(() => {}, 60000);
            }
            return realTimeout(fn, ms, ...args);
        }) as typeof setTimeout);
        const stream = () =>
            new ReadableStream<Uint8Array>({
                cancel() {
                    cancelled++;
                },
            });
        const lifecycle = createSessionLifecycle({
            apiToken: "test-token",
            ptyManager: ptyManager as never,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 0,
            detectedEditors: [],
            trayStateTracker: new TrayStateTracker(),
            discoverPiModels: (context) =>
                fetchPiModels(context, {
                    now: () => clock,
                    resolveCli: () => "/probe/bin/pi",
                    schedule: (callback, ms) => {
                        expect(ms).toBe(60000);
                        probeDeadline = callback;
                        return () => {};
                    },
                    spawn: () => ({
                        stdout: stream(),
                        stderr: stream(),
                        write: async () => {},
                        end: async () => {
                            ended++;
                        },
                        kill() {
                            killed++;
                        },
                        exited: new Promise(() => {}),
                    }),
                }),
        });
        const options = { type: "pi" as const, thinking: "xhigh" as const };
        try {
            const launch = lifecycle.createSession({
                owner: { projectId },
                type: "pi",
                agentOptions: options,
            });
            await waitFor(async () => !!probeDeadline);
            clock = 9999;
            expect(ptyManager.spawns).toHaveLength(0);
            expect(killed).toBe(0);
            clock = 10000;
            launchDeadline!();
            const id = await launch;
            expect(ptyManager.spawns).toHaveLength(1);
            expect(ptyManager.spawns[0].args).toContain("high");
            expect(killed).toBe(1);
            expect(ended).toBe(1);
            expect(cancelled).toBe(2);
            clock = 60001;
            probeDeadline!();
            await Promise.resolve();
            expect(ptyManager.spawns).toHaveLength(1);
            expect(options.thinking).toBe("xhigh");
            expect(
                (await store.getProject(projectId))?.sessions.find((s) => s.id === id)
                    ?.agentOptions,
            ).toMatchObject({ thinking: "high" });
        } finally {
            timer.mockRestore();
        }
    });

    it("every spawned session's env carries TASKFLOW_API_TOKEN next to TASKFLOW_API_URL", async () => {
        const task = await store.createTask({ projectId, title: "Shell", description: "" });
        await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "shell",
            shell: testShell,
        });
        const spawn = ptyManager.spawns.at(-1)!;
        expect(spawn.env?.TASKFLOW_API_TOKEN).toBe("test-token");
        expect(spawn.env?.TASKFLOW_API_URL).toBeTruthy();
    });

    it("deletes output that was still being written when the session exited", async () => {
        const task = await store.createTask({ projectId, title: "Task", description: "" });
        const sessionId = await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "codex",
        });

        ptyManager.emit(sessionId, "last words\r\n");
        ptyManager.close(sessionId);

        await waitFor(async () => (await store.getTask(task.id))?.sessions.length === 0);
        await sessionLifecycle.drainSessionOutput();
        expect((await store.getSessionHistory(task.id, sessionId)).data).toBe("");
    });

    it("drains output still queued when asked", async () => {
        const task = await store.createTask({ projectId, title: "Task", description: "" });
        const sessionId = await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "codex",
        });

        for (let i = 0; i < 50; i += 1) ptyManager.emit(sessionId, `line ${i}\n`);
        await sessionLifecycle.drainSessionOutput();

        expect((await store.getSessionHistory(task.id, sessionId)).lastSequence).toBe(50);
    });

    /**
     * Spawn records without `env`, which every session now carries. Everything
     * else stays pinned, so a stray `initialOutput`/`startSequence`/`cols`/`rows`
     * on a fresh (non-resume) launch still fails these assertions.
     */
    function spawnIdentities(): Array<Omit<FakePtyManager["spawns"][number], "env">> {
        return ptyManager.spawns.map(({ env: _env, ...rest }) => rest);
    }

    it("preserves both session refs when sessions are created concurrently", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };

        await Promise.all([
            router.handle(MSG.SESSION_CREATE, { taskId: task.id, type: "codex" }),
            router.handle(MSG.SESSION_CREATE, { taskId: task.id, type: "claude" }),
        ]);

        const updated = await store.getTask(task.id);
        expect(updated?.sessions).toHaveLength(2);
        expect(updated?.sessions.map((session) => session.type).sort()).toEqual([
            "claude",
            "codex",
        ]);
    });

    it("closes the agent it started when its task is deleted mid-launch", async () => {
        let enterAcquire!: () => void;
        const acquiring = new Promise<void>((resolve) => {
            enterAcquire = resolve;
        });
        let openLock!: () => void;
        const lockFree = new Promise<void>((resolve) => {
            openLock = resolve;
        });
        let lockReleased = false;
        const lifecycle = createSessionLifecycle({
            apiToken: "test-token",
            ptyManager: ptyManager as never,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 0,
            detectedEditors: [],
            trayStateTracker: new TrayStateTracker(),
            nativeSessionDiscovery: {
                ...NO_CONVERSATIONS,
                // Another Codex launch holds the lock while it identifies its session.
                acquire: async () => {
                    enterAcquire();
                    await lockFree;
                    return async () => {
                        lockReleased = true;
                    };
                },
            },
        });
        const task = await store.createTask({ projectId, title: "Task", description: "" });
        const launch = lifecycle.createSession({ owner: { taskId: task.id }, type: "codex" });
        await acquiring;
        await store.deleteTask(task.id);
        openLock();

        await expectRejects(launch, "Task not found");
        expect(ptyManager.spawns).toHaveLength(1);
        expect(ptyManager.closed).toEqual([ptyManager.spawns[0].id]);
        expect(lockReleased).toBe(true);
    });

    it("renaming a task session tells every client", async () => {
        const task = await store.createTask({ projectId, title: "Task", description: "" });
        const sessionId = await sessionLifecycle.createSession({
            owner: { taskId: task.id },
            type: "codex",
        });
        events.length = 0;

        await router.handle(MSG.SESSION_RENAME, { sessionId, label: "Renamed" });

        const update = events.find((event) => event.type === MSG.TASK_UPDATED);
        expect(
            (update?.payload as { sessions: SessionRef[] } | undefined)?.sessions[0]?.label,
        ).toBe("Renamed");
    });

    it("renames a master session and tells every client", async () => {
        const sessionId = await sessionLifecycle.createSession({
            owner: { master: true },
            type: "shell",
            shell: testShell,
        });
        events.length = 0;

        expect(await sessionLifecycle.renameSession(sessionId, "Renamed")).toBe(true);

        expect(store.getMasterSessions().find((s) => s.id === sessionId)?.label).toBe("Renamed");
        expect(events.map((event) => event.type)).toContain(MSG.MASTER_SESSIONS_LIST);
        expect(await sessionLifecycle.renameSession("missing", "Renamed")).toBe(false);
    });

    it("marks agent sessions as working when they start", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "codex",
        })) as { sessionId: string };

        expect(events).toContainEqual({
            type: MSG.SESSION_STATUS,
            payload: { sessionId: created.sessionId, status: "initializing" },
        });
    });

    it("persists project-level sessions on the project", async () => {
        const created = (await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
        })) as { sessionId: string };

        const project = await store.getProject(projectId);
        expect(project?.sessions).toHaveLength(1);
        expect(project?.sessions[0]?.id).toBe(created.sessionId);
    });

    it("records a shell session's shell name, and none on an agent session", async () => {
        const shell = (await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "shell",
            shell: testShell,
        })) as { sessionId: string };
        const agent = (await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
        })) as { sessionId: string };

        const sessions = (await store.getProject(projectId))?.sessions ?? [];
        expect(sessions.find((s) => s.id === shell.sessionId)?.shell).toBe(
            isWindows ? "cmd" : "sh",
        );
        expect(sessions.find((s) => s.id === agent.sessionId)?.shell).toBeUndefined();
    });

    it("uses the task worktree path as the session cwd when available", async () => {
        const task = await store.createTask({
            projectId,
            title: "Task",
            description: "test",
            worktree: {
                enabled: true,
                path: join(tempDir, "project", ".worktrees", "task"),
                branch: "task/task",
                pr: null,
            },
        });

        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "shell",
            shell: testShell,
        })) as { sessionId: string };

        expect(spawnIdentities()).toContainEqual({
            id: created.sessionId,
            cwd: join(tempDir, "project", ".worktrees", "task"),
            command: testShell,
            args: [],
        });
    });

    it("defaults agent session labels to the agent name", async () => {
        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
        });
        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "claude",
        });

        const project = await store.getProject(projectId);
        expect(project?.sessions.map((session) => session.label)).toEqual(["Codex", "Claude"]);
    });

    it("lets an explicit Claude manual mode override a bypass default", async () => {
        await settingsStore.update({ claude: { permissionMode: "bypassPermissions" } });

        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "claude",
            agentOptions: { type: "claude", permissionMode: "manual" },
        });

        const args = ptyManager.spawns.at(-1)?.args ?? [];
        expect(args).toContain("--permission-mode");
        expect(args).toContain("default");
        expect(args).not.toContain("bypassPermissions");
        expect(args).not.toContain("--dangerously-skip-permissions");
    });

    it("fills an option left unset from the Settings of launch time", async () => {
        // A saved action with an inherited field stores no value for it, so a
        // later Settings change reaches its next launch.
        const saved = { type: "codex" as const, model: "gpt-test" };
        await settingsStore.update({ codex: { defaultReasoningEffort: "xhigh" } });
        await router.handle(MSG.SESSION_CREATE, { projectId, type: "codex", agentOptions: saved });
        expect(ptyManager.spawns.at(-1)?.args).toContain('model_reasoning_effort="xhigh"');

        // ...unless the pinned model cannot run it: then the model's default.
        codexInventory.models = [
            {
                id: "gpt-test",
                model: "gpt-test",
                displayName: "GPT test",
                description: "",
                hidden: false,
                supportedReasoningEfforts: [
                    { reasoningEffort: "low", description: "" },
                    { reasoningEffort: "medium", description: "" },
                ],
                defaultReasoningEffort: "medium",
                inputModalities: ["text"],
                isDefault: false,
            },
        ];
        await router.handle(MSG.SESSION_CREATE, { projectId, type: "codex", agentOptions: saved });
        expect(ptyManager.spawns.at(-1)?.args).toContain('model_reasoning_effort="medium"');
        // A pair the run chose whole is the user's call.
        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
            agentOptions: { ...saved, reasoningEffort: "xhigh" },
        });
        expect(ptyManager.spawns.at(-1)?.args).toContain('model_reasoning_effort="xhigh"');

        await settingsStore.update({ codex: { defaultReasoningEffort: "low" } });
        await router.handle(MSG.SESSION_CREATE, { projectId, type: "codex", agentOptions: saved });
        const args = ptyManager.spawns.at(-1)?.args ?? [];
        expect(args).toContain('model_reasoning_effort="low"');
        expect(args).toContain("gpt-test");
    });

    it("passes Claude's native Remote Control launch flag", async () => {
        await sessionLifecycle.createSession({
            owner: { master: true },
            type: "claude",
            cwd: tempDir,
            remoteControl: true,
            sessionName: "Taskflow Test",
            internal: true,
        });

        const args = ptyManager.spawns.at(-1)?.args ?? [];
        expect(args).toContain("--remote-control");
        expect(args).toContain("--name");
        expect(args).toContain("Taskflow Test");
    });

    it("marks a registered Remote Control session so it is never offered for restore", async () => {
        const sessionId = await sessionLifecycle.createSession({
            owner: { master: true },
            type: "claude",
            cwd: tempDir,
            remoteControl: true,
        });

        const session = store.getMasterSessions().find((s) => s.id === sessionId);
        expect(session?.remoteControl).toBe(true);
    });

    it("uses the configured root as the default master-session cwd", async () => {
        const created = (await router.handle(MSG.SESSION_CREATE, {
            master: true,
            type: "shell",
            shell: testShell,
        })) as { sessionId: string };

        expect(spawnIdentities()).toContainEqual({
            id: created.sessionId,
            cwd: config.baseDir,
            command: testShell,
            args: [],
        });
    });

    it("rejects invalid Claude launch options before spawning a session", async () => {
        let error: unknown;
        try {
            await router.handle(MSG.SESSION_CREATE, {
                projectId,
                type: "claude",
                agentOptions: { type: "claude", permissionMode: "reckless" },
            });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain("permissionMode");
        expect(ptyManager.spawns).toHaveLength(0);
    });

    it("closes live sessions and clears archived session refs before archiving", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "codex",
        })) as { sessionId: string };

        await router.handle(MSG.TASK_ARCHIVE, { id: task.id });

        expect(ptyManager.closed).toContain(created.sessionId);
        const archived = (await store.listArchived()).find((entry) => entry.id === task.id);
        expect(archived?.sessions).toHaveLength(0);
    });

    it("returns session history while session is active and cleans up after exit", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "codex",
        })) as { sessionId: string };

        ptyManager.emit(created.sessionId, "step 1\n");
        ptyManager.emit(created.sessionId, "step 2\n");

        expect(
            await router.handle(MSG.SESSION_HISTORY, {
                taskId: task.id,
                sessionId: created.sessionId,
            }),
        ).toEqual({
            data: "step 1\nstep 2\n",
            lastSequence: 2,
        });

        await router.handle(MSG.SESSION_CLOSE, { sessionId: created.sessionId });

        expect(
            await router.handle(MSG.SESSION_HISTORY, {
                taskId: task.id,
                sessionId: created.sessionId,
            }),
        ).toEqual({
            data: "",
            lastSequence: 0,
        });
    });

    it("returns snapshot for active session", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "codex",
        })) as { sessionId: string };

        const result = await router.handle(MSG.SESSION_SNAPSHOT, {
            sessionId: created.sessionId,
        });
        expect(result).toEqual({
            snapshot: `[snapshot:${created.sessionId}]`,
            lastSequence: 0,
        });
    });

    it("returns session history for project-level sessions and cleans up after exit", async () => {
        const created = (await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
        })) as { sessionId: string };

        ptyManager.emit(created.sessionId, "project step\n");

        expect(
            await router.handle(MSG.SESSION_HISTORY, {
                projectId,
                sessionId: created.sessionId,
            }),
        ).toEqual({
            data: "project step\n",
            lastSequence: 1,
        });

        await router.handle(MSG.SESSION_CLOSE, { sessionId: created.sessionId });

        expect(
            await router.handle(MSG.SESSION_HISTORY, {
                projectId,
                sessionId: created.sessionId,
            }),
        ).toEqual({
            data: "",
            lastSequence: 0,
        });
    });

    it("drops the ref of an agent that exits while its launch is still saving it", async () => {
        const exitingPty = new FakePtyManager();
        const spawn = exitingPty.spawn.bind(exitingPty);
        exitingPty.spawn = (options) => {
            const id = spawn(options);
            queueMicrotask(() => exitingPty.close(id));
            return id;
        };
        const lifecycle = createSessionLifecycle({
            apiToken: "test-token",
            ptyManager: exitingPty as never,
            taskStore: store,
            settingsStore,
            broadcast: () => {},
            getPort: () => 0,
            detectedEditors: [],
            trayStateTracker: new TrayStateTracker(),
        });
        const task = await store.createTask({ projectId, title: "Task", description: "" });

        await lifecycle.createSession({ owner: { taskId: task.id }, type: "claude" });
        await lifecycle.drainSessionOutput();

        expect((await store.getTask(task.id))?.sessions).toEqual([]);
    });

    it("starts no agent when the session is closed while it resumes", async () => {
        const task = await store.createTask({ projectId, title: "Task", description: "" });
        await store.updateTask(task.id, {
            sessions: [
                {
                    id: "closing-resume",
                    type: "codex",
                    label: "Codex",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "previous-boot",
                    state: "interrupted",
                    nativeSessionId: "native-session",
                    cwd: (await store.getProject(projectId))!.path,
                    agentOptions: { type: "codex" },
                },
            ],
        });
        let enterResume!: () => void;
        const resuming = new Promise<void>((resolve) => {
            enterResume = resolve;
        });
        let openResume!: () => void;
        const resumeGate = new Promise<void>((resolve) => {
            openResume = resolve;
        });
        sessionLifecycle.setRecoveredSessionResumeHandler(async () => {
            enterResume();
            await resumeGate;
            return undefined;
        });

        const resume = router.handle(MSG.SESSION_RESUME, { sessionId: "closing-resume" });
        await resuming;
        // Another client closes the interrupted session while it resumes.
        await router.handle(MSG.SESSION_CLOSE, { sessionId: "closing-resume" });
        openResume();

        await expectRejects(resume, "cancelled");
        expect(ptyManager.spawns).toHaveLength(0);
        expect(ptyManager.has("closing-resume")).toBe(false);
        expect((await store.getTask(task.id))?.sessions).toEqual([]);
    });

    it("resumes an interrupted agent with its native ID and retained transcript", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const project = await store.getProject(projectId);
        await store.appendSessionOutput(task.id, "taskflow-session", 1, "retained ");
        await store.appendSessionOutput(task.id, "taskflow-session", 7, "output\n");
        await store.updateTask(task.id, {
            sessions: [
                {
                    id: "taskflow-session",
                    type: "codex",
                    label: "Codex",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "previous-boot",
                    state: "interrupted",
                    nativeSessionId: "native-session",
                    cwd: project!.path,
                    agentOptions: { type: "codex" },
                },
            ],
        });

        const response = (await router.handle(MSG.SESSION_RESUME, {
            sessionId: "taskflow-session",
            cols: 142,
            rows: 38,
        })) as { sessionId: string };

        expect(response.sessionId).toBe("taskflow-session");
        const spawn = ptyManager.spawns.at(-1)!;
        expect(spawn.args?.slice(0, 2)).toEqual(["resume", "native-session"]);
        expect(spawn.initialOutput).toStartWith("retained output");
        expect(spawn.startSequence).toBe(7);
        expect(spawn.cols).toBe(142);
        expect(spawn.rows).toBe(38);
        const updated = await store.getTask(task.id);
        expect(updated?.sessions[0].state).toBe("live");
        expect(updated?.sessions[0].nativeSessionId).toBe("native-session");
        expect(updated?.sessions[0].bootId).toBe(config.bootId);
    });

    async function addAccounts(): Promise<void> {
        await settingsStore.update({
            claude: { accounts: [{ id: "c-work", name: "work", homeDir: "/homes/claude-work" }] },
            codex: { accounts: [{ id: "x-work", name: "work", homeDir: "/homes/codex-work" }] },
        });
    }

    it("launches Claude with the chosen account's config dir and records it", async () => {
        await addAccounts();
        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "claude",
            agentOptions: { type: "claude", account: "c-work" },
        });

        const spawn = ptyManager.spawns.at(-1)!;
        expect(spawn.env?.CLAUDE_CONFIG_DIR).toBe("/homes/claude-work");
        const project = await store.getProject(projectId);
        expect(project?.sessions.at(-1)?.agentHomeDir).toBe("/homes/claude-work");
        expect(project?.sessions.at(-1)?.agentOptions).toMatchObject({ account: "c-work" });
        expect(project?.sessions.at(-1)?.label).toBe("Claude · work");
    });

    it("uses the project account and lets an explicit default override it", async () => {
        await addAccounts();
        await store.updateProject(projectId, { agentAccounts: { codex: "x-work" } });

        await router.handle(MSG.SESSION_CREATE, { projectId, type: "codex" });
        expect(ptyManager.spawns.at(-1)?.env?.CODEX_HOME).toBe("/homes/codex-work");
        expect(discoveryHomes.at(-1)).toBe("/homes/codex-work");

        await router.handle(MSG.SESSION_CREATE, {
            projectId,
            type: "codex",
            agentOptions: { type: "codex", account: "default" },
        });
        expect(ptyManager.spawns.at(-1)?.env?.CODEX_HOME).toBeUndefined();
        const project = await store.getProject(projectId);
        expect(project?.sessions.at(-1)?.agentHomeDir).toBe(inheritedAgentHome("codex"));
        expect(project?.sessions.at(-1)?.label).toBe("Codex");
    });

    it("fails the launch for an unknown account without spawning", async () => {
        const before = ptyManager.spawns.length;
        let error: unknown;
        try {
            await router.handle(MSG.SESSION_CREATE, {
                projectId,
                type: "claude",
                agentOptions: { type: "claude", account: "missing" },
            });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('Unknown Claude account "missing"');
        expect(ptyManager.spawns.length).toBe(before);
    });

    it("resumes with the saved home dir even after the account is deleted", async () => {
        const task = (await router.handle(MSG.TASK_CREATE, {
            projectId,
            title: "Task",
        })) as { id: string };
        const project = await store.getProject(projectId);
        await store.updateTask(task.id, {
            sessions: [
                {
                    id: "resumable",
                    type: "codex",
                    label: "Codex · work",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "previous-boot",
                    state: "interrupted",
                    nativeSessionId: "native",
                    cwd: project!.path,
                    agentOptions: { type: "codex", account: "x-deleted" },
                    agentHomeDir: "/homes/codex-old",
                },
            ],
        });

        await router.handle(MSG.SESSION_RESUME, { sessionId: "resumable" });

        const spawn = ptyManager.spawns.at(-1)!;
        expect(spawn.env?.CODEX_HOME).toBe("/homes/codex-old");
        const updated = await store.getTask(task.id);
        expect(updated?.sessions[0].agentHomeDir).toBe("/homes/codex-old");
        expect(updated?.sessions[0].label).toBe("Codex · work");
    });

    describe("session move", () => {
        afterEach(() => {
            mock.restore();
        });

        async function twoTasks() {
            const a = await store.createTask({ projectId, title: "A", description: "" });
            const b = await store.createTask({ projectId, title: "B", description: "" });
            return { a, b };
        }

        async function codexIn(taskId: string): Promise<string> {
            return sessionLifecycle.createSession({ owner: { taskId }, type: "codex" });
        }

        const logPath = (ownerId: string, sessionId: string) =>
            join(tempDir, "session-logs", `${ownerId}--${sessionId}.jsonl`);
        const exists = (path: string) =>
            stat(path).then(
                () => true,
                () => false,
            );

        /**
         * Resolves once a withOwnerLocks call covering every key in `keys` has
         * been made. withOwnerLocks reserves its keys synchronously, so by then
         * that caller is ahead of any later one on those keys.
         */
        function lockRequested(keys: string[]): Promise<void> {
            const realLocks = store.withOwnerLocks.bind(store);
            return new Promise((resolve) => {
                spyOn(store, "withOwnerLocks").mockImplementation((requested, work) => {
                    const result = realLocks(requested, work);
                    if (keys.every((key) => requested.includes(key))) resolve();
                    return result;
                });
            });
        }

        it("moves a task session to another task with its log and cwd", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            const before = (await store.getTask(a.id))!.sessions[0];
            ptyManager.emit(sessionId, "before\r\n");

            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });
            ptyManager.emit(sessionId, "after\r\n");
            await sessionLifecycle.drainSessionOutput();

            expect((await store.getTask(a.id))?.sessions).toEqual([]);
            expect((await store.getTask(b.id))?.sessions).toEqual([before]);
            expect((await store.getSessionHistory(b.id, sessionId)).data).toBe(
                "before\r\nafter\r\n",
            );
            expect((await store.getSessionHistory(a.id, sessionId)).data).toBe("");
            expect(ptyManager.spawns).toHaveLength(1);
        });

        it("broadcasts both owners", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            events.length = 0;

            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });

            const updatedIds = events
                .filter((event) => event.type === MSG.TASK_UPDATED)
                .map((event) => (event.payload as { id: string }).id);
            expect(updatedIds).toEqual([a.id, b.id]);
        });

        it("moves between project level, a task and master", async () => {
            const task = await store.createTask({ projectId, title: "T", description: "" });
            const sessionId = await sessionLifecycle.createSession({
                owner: { projectId },
                type: "claude",
            });

            await sessionLifecycle.moveSession(sessionId, { taskId: task.id });
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toEqual({
                taskId: task.id,
                projectId,
            });

            await sessionLifecycle.moveSession(sessionId, { master: true });
            expect(store.getMasterSessions().map((s) => s.id)).toEqual([sessionId]);
            expect((await store.getTask(task.id))?.sessions).toEqual([]);
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toEqual({ master: true });

            await sessionLifecycle.moveSession(sessionId, { projectId });
            expect(store.getMasterSessions()).toEqual([]);
            expect((await store.getProject(projectId))?.sessions.map((s) => s.id)).toEqual([
                sessionId,
            ]);
        });

        it("removes the session from its new owner when it exits after a move", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            ptyManager.emit(sessionId, "output\r\n");
            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });

            ptyManager.close(sessionId);
            await sessionLifecycle.drainSessionOutput();

            expect((await store.getTask(b.id))?.sessions).toEqual([]);
            expect((await store.getSessionHistory(b.id, sessionId)).data).toBe("");
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toBeNull();
        });

        it("serves history from the new owner even when the client names the old one", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            ptyManager.emit(sessionId, "hello\r\n");
            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });

            expect(await router.handle(MSG.SESSION_HISTORY, { taskId: a.id, sessionId })).toEqual({
                data: "hello\r\n",
                lastSequence: 1,
            });
        });

        it("records the native id on the new owner after a blocked move, then frees the launch lock", async () => {
            let resolveDiscovery!: (id: string) => void;
            const discovered = new Promise<string>((resolve) => {
                resolveDiscovery = resolve;
            });
            let isReleased = false;
            let markReleased!: () => void;
            const released = new Promise<void>((resolve) => {
                markReleased = resolve;
            });
            const lifecycle = createSessionLifecycle({
                apiToken: "test-token",
                ptyManager: ptyManager as never,
                taskStore: store,
                settingsStore,
                broadcast: () => {},
                getPort: () => 0,
                detectedEditors: [],
                trayStateTracker: new TrayStateTracker(),
                nativeSessionDiscovery: {
                    ...NO_CONVERSATIONS,
                    acquire: async () => async () => {
                        isReleased = true;
                        markReleased();
                    },
                    discover: () => discovered,
                },
            });
            const { a, b } = await twoTasks();
            const sessionId = await lifecycle.createSession({
                owner: { taskId: a.id },
                type: "codex",
                prompt: "Do it",
            });
            let openB!: () => void;
            const bHeld = store.withOwnerLocks(
                [`task:${b.id}`],
                () =>
                    new Promise<void>((resolve) => {
                        openB = resolve;
                    }),
            );
            // The move takes the session's queue, then blocks on B's owner lock.
            const move = lifecycle.moveSession(sessionId, { taskId: b.id });

            resolveDiscovery("native-1");
            await Bun.sleep(5);
            // Another instance could claim the conversation before the id is stored.
            expect(isReleased).toBe(false);
            openB();
            await Promise.all([bHeld, move]);

            await released;
            expect((await store.getTask(b.id))?.sessions[0]?.nativeSessionId).toBe("native-1");
        });

        it("writes a moved session's last output to its new owner during shutdown", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });
            await sessionLifecycle.prepareForShutdown();

            // The PTY flushes its last output, then exits, as closeAll does.
            ptyManager.emit(sessionId, "last words\r\n");
            ptyManager.close(sessionId);
            await sessionLifecycle.drainSessionOutput();

            expect((await store.getSessionHistory(b.id, sessionId)).data).toBe("last words\r\n");
            expect(await exists(logPath(a.id, sessionId))).toBe(false);
        });

        it("refuses sessions and targets it cannot move", async () => {
            const { a, b } = await twoTasks();
            const shell = await sessionLifecycle.createSession({
                owner: { taskId: a.id },
                type: "shell",
                shell: testShell,
            });
            const agent = await codexIn(a.id);

            await expectRejects(
                sessionLifecycle.moveSession(shell, { taskId: b.id }),
                "Only agent sessions can be moved",
            );
            await expectRejects(
                sessionLifecycle.moveSession(agent, { taskId: a.id }),
                "Session is already there",
            );
            await expectRejects(
                sessionLifecycle.moveSession(agent, { taskId: "missing" }),
                "Task not found",
            );
            await expectRejects(
                sessionLifecycle.moveSession(agent, { projectId: "missing" }),
                "Project not found",
            );
            await expectRejects(
                sessionLifecycle.moveSession(agent, { taskId: b.id, master: true }),
                "Exactly one of taskId, projectId, or master is required",
            );
            await expectRejects(
                sessionLifecycle.moveSession("nope", { taskId: b.id }),
                "Session is not running",
            );
        });

        it("refuses flow and remote agent sessions and archived targets", async () => {
            const { a, b } = await twoTasks();
            const flow = await sessionLifecycle.createSession({
                owner: { taskId: a.id },
                type: "codex",
                flow: { flowId: "f1", actionEntryId: "e1" },
            });
            const remote = await sessionLifecycle.createSession({
                owner: { master: true },
                type: "claude",
                remoteControl: true,
            });
            const agent = await codexIn(a.id);
            await router.handle(MSG.TASK_ARCHIVE, { id: b.id });

            await expectRejects(
                sessionLifecycle.moveSession(flow, { projectId }),
                "Flow sessions cannot be moved",
            );
            await expectRejects(
                sessionLifecycle.moveSession(remote, { projectId }),
                "The remote agent session cannot be moved",
            );
            await expectRejects(
                sessionLifecycle.moveSession(agent, { taskId: b.id }),
                "Task not found",
            );
        });

        it("keeps another instance's session refs on both owners", async () => {
            const { a, b } = await twoTasks();
            const foreign: SessionRef = {
                id: "foreign",
                type: "claude",
                label: "Claude",
                createdAt: new Date().toISOString(),
                instance: "dev-other",
                bootId: "other-boot",
                state: "live",
            };
            await store.updateTask(a.id, { sessions: [foreign] });
            await store.updateTask(b.id, { sessions: [{ ...foreign, id: "foreign-b" }] });
            const sessionId = await codexIn(a.id);

            await sessionLifecycle.moveSession(sessionId, { taskId: b.id });

            expect((await store.getTask(a.id))?.sessions.map((s) => s.id)).toEqual(["foreign"]);
            expect((await store.getTask(b.id))?.sessions.map((s) => s.id)).toEqual([
                "foreign-b",
                sessionId,
            ]);
        });

        it("leaves the session where it was when the target cannot be written", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            ptyManager.emit(sessionId, "kept\r\n");
            await sessionLifecycle.drainSessionOutput();
            spyOn(store, "updateTask").mockImplementationOnce(() =>
                Promise.reject(new Error("disk full")),
            );

            await expectRejects(
                sessionLifecycle.moveSession(sessionId, { taskId: b.id }),
                "disk full",
            );

            expect((await store.getTask(a.id))?.sessions.map((s) => s.id)).toEqual([sessionId]);
            expect((await store.getTask(b.id))?.sessions).toEqual([]);
            expect((await store.getSessionHistory(a.id, sessionId)).data).toBe("kept\r\n");
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toEqual({
                taskId: a.id,
                projectId,
            });
        });

        it("undoes the target write when the source cannot be cleared", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            const realUpdate = store.updateTask.bind(store);
            spyOn(store, "updateTask")
                .mockImplementationOnce(realUpdate)
                .mockImplementationOnce(() => Promise.reject(new Error("disk full")));

            await expectRejects(
                sessionLifecycle.moveSession(sessionId, { taskId: b.id }),
                "disk full",
            );

            expect((await store.getTask(a.id))?.sessions.map((s) => s.id)).toEqual([sessionId]);
            expect((await store.getTask(b.id))?.sessions).toEqual([]);
        });

        it("rolls back a move into Master whose write fails", async () => {
            const { a } = await twoTasks();
            const sessionId = await codexIn(a.id);
            ptyManager.emit(sessionId, "kept\r\n");
            await sessionLifecycle.drainSessionOutput();
            spyOn(store, "addMasterSession").mockImplementationOnce(() =>
                Promise.reject(new Error("disk full")),
            );

            await expectRejects(
                sessionLifecycle.moveSession(sessionId, { master: true }),
                "disk full",
            );

            expect(store.getMasterSessions()).toEqual([]);
            expect((await store.getTask(a.id))?.sessions.map((s) => s.id)).toEqual([sessionId]);
            expect((await store.getSessionHistory(a.id, sessionId)).data).toBe("kept\r\n");
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toEqual({
                taskId: a.id,
                projectId,
            });
        });

        it("rolls back a move out of Master whose source removal fails", async () => {
            const { a } = await twoTasks();
            const sessionId = await sessionLifecycle.createSession({
                owner: { master: true },
                type: "codex",
            });
            spyOn(store, "removeMasterSession").mockImplementationOnce(() =>
                Promise.reject(new Error("disk full")),
            );

            await expectRejects(
                sessionLifecycle.moveSession(sessionId, { taskId: a.id }),
                "disk full",
            );

            expect(store.getMasterSessions().map((s) => s.id)).toEqual([sessionId]);
            expect((await store.getTask(a.id))?.sessions).toEqual([]);
            expect(await sessionLifecycle.getSessionOwner(sessionId)).toEqual({ master: true });
        });

        it("finishes an in-flight move before shutdown marks sessions, then refuses moves", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const held = store.withOwnerLocks([`task:${b.id}`], () => gate);
            const move = sessionLifecycle.moveSession(sessionId, { taskId: b.id });
            let prepared = false;
            const prepare = sessionLifecycle.prepareForShutdown().then(() => {
                prepared = true;
            });

            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(prepared).toBe(false);
            release();
            await Promise.all([held, move, prepare]);

            expect((await store.getTask(b.id))?.sessions[0]?.state).toBe("interrupted");
            await expectRejects(
                sessionLifecycle.moveSession(sessionId, { taskId: a.id }),
                "Taskflow is shutting down",
            );
        });

        it("archiving the target after a move stops the moved session", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const held = store.withOwnerLocks([`task:${b.id}`], () => gate);
            const moveQueued = lockRequested([`task:${a.id}`, `task:${b.id}`]);
            const move = sessionLifecycle.moveSession(sessionId, { taskId: b.id });
            // The move holds its place on B's lock before the archive asks for it.
            await moveQueued;
            const archive = router.handle(MSG.TASK_ARCHIVE, { id: b.id });

            release();
            await Promise.all([held, move, archive]);

            expect(ptyManager.closed).toContain(sessionId);
            expect((await store.getArchived(b.id))?.sessions).toEqual([]);
        });

        it("deleting the source during a move keeps the moved transcript", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);
            ptyManager.emit(sessionId, "keep me\r\n");
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const held = store.withOwnerLocks([`task:${a.id}`], () => gate);
            const moveQueued = lockRequested([`task:${a.id}`, `task:${b.id}`]);
            const move = sessionLifecycle.moveSession(sessionId, { taskId: b.id });
            await moveQueued;
            const remove = router.handle(MSG.TASK_DELETE, { id: a.id });

            release();
            await Promise.all([held, move, remove]);
            await sessionLifecycle.drainSessionOutput();

            expect(ptyManager.closed).not.toContain(sessionId);
            expect((await store.getSessionHistory(b.id, sessionId)).data).toBe("keep me\r\n");
        });

        it("moves through the SESSION_MOVE message", async () => {
            const { a, b } = await twoTasks();
            const sessionId = await codexIn(a.id);

            expect(await router.handle(MSG.SESSION_MOVE, { sessionId, taskId: b.id })).toEqual({
                success: true,
            });
            expect((await store.getTask(b.id))?.sessions.map((s) => s.id)).toEqual([sessionId]);
        });
    });
});
