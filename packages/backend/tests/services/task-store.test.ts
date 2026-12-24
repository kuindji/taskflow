import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { TaskStore } from "../../src/services/task-store";
import {
    mkdtemp,
    mkdir,
    readFile,
    realpath,
    rename,
    rm,
    stat,
    unlink,
    writeFile,
} from "fs/promises";
import type { FileOperations } from "../../src/services/write-file-atomic";
import { expectRejects } from "../expect-rejects";
import { join } from "path";
import { tmpdir } from "os";

describe("TaskStore", () => {
    let store: TaskStore;
    let tempDir: string;

    const newStore = () =>
        new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
            masterSessionsFile: join(tempDir, "master.json"),
        });

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-test-"));
        store = newStore();
        await store.init();
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    async function createProjectDir(name: string): Promise<string> {
        const dir = join(tempDir, name);
        await mkdir(dir, { recursive: true });
        // realpath resolves symlinks (e.g. /var -> /private/var on macOS)
        const { realpath } = await import("fs/promises");
        return realpath(dir);
    }

    describe("projects", () => {
        it("starts with empty project list", async () => {
            const projects = await store.listProjects();
            expect(projects).toEqual([]);
        });

        it("adds and lists projects", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            expect(project.name).toBe("test");
            expect(project.path).toBe(projectDir);
            expect(project.id).toBeTruthy();

            const projects = await store.listProjects();
            expect(projects).toHaveLength(1);
            expect(projects[0].name).toBe("test");
        });

        it("removes projects", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            await store.removeProject(project.id);
            const projects = await store.listProjects();
            expect(projects).toEqual([]);
        });

        it("removes projects with their active and archived tasks", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const activeTask = await store.createTask({
                projectId: project.id,
                title: "Active task",
                description: "test",
            });
            const archivedTask = await store.createTask({
                projectId: project.id,
                title: "Archived task",
                description: "test",
            });
            await store.appendSessionOutput(activeTask.id, "session-1", 1, "active");
            await store.appendSessionOutput(archivedTask.id, "session-2", 1, "archived");
            await store.archiveTask(archivedTask.id);

            await store.removeProject(project.id);

            expect(await store.listProjects()).toEqual([]);
            expect(await store.listTasks(project.id)).toEqual([]);
            expect(
                (await store.listArchived()).filter((task) => task.projectId === project.id),
            ).toEqual([]);
            expect(await store.getSessionHistory(activeTask.id, "session-1")).toEqual({
                data: "",
                lastSequence: 0,
            });
            expect(await store.getSessionHistory(archivedTask.id, "session-2")).toEqual({
                data: "",
                lastSequence: 0,
            });
        });

        it("recovers from corrupt projects.json but still rewrites on the next save", async () => {
            await writeFile(join(tempDir, "projects.json"), "{bad json");

            expect(await store.listProjects()).toEqual([]);

            const projectDir = await createProjectDir("rewritten");
            const project = await store.addProject({ name: "rewritten", path: projectDir });
            const projects = await store.listProjects();

            expect(projects).toHaveLength(1);
            expect(projects[0].id).toBe(project.id);
        });

        it("surfaces non-recoverable project store read errors", async () => {
            const unreadableStore = new TaskStore({
                projectsFile: tempDir,
                tasksDir: join(tempDir, "tasks"),
                archiveDir: join(tempDir, "archive"),
                sessionLogsDir: join(tempDir, "session-logs"),
                taskLogsDir: join(tempDir, "task-logs"),
            });

            expect(unreadableStore.listProjects()).rejects.toThrow();
        });

        it("persists and clears the default workspace init command", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({
                name: "test",
                path: projectDir,
                defaultInitCommand: "bun install",
            });

            expect(project.defaultInitCommand).toBe("bun install");

            const updated = await store.updateProject(project.id, {
                defaultInitCommand: "pnpm install",
            });
            expect(updated.defaultInitCommand).toBe("pnpm install");

            const cleared = await store.updateProject(project.id, {
                defaultInitCommand: "",
            });
            expect(cleared.defaultInitCommand).toBeUndefined();
            expect((await store.getProject(project.id))?.defaultInitCommand).toBeUndefined();
        });
    });

    describe("tasks", () => {
        it("creates and lists tasks", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "My task",
                description: "test",
            });
            expect(task.title).toBe("My task");
            expect(task.status).toBe("active");
            expect(task.worktree.enabled).toBe(false);

            const tasks = await store.listTasks();
            expect(tasks).toHaveLength(1);
        });

        it("lists tasks filtered by project", async () => {
            const p1Dir = await createProjectDir("p1");
            const p2Dir = await createProjectDir("p2");
            const p1 = await store.addProject({ name: "p1", path: p1Dir });
            const p2 = await store.addProject({ name: "p2", path: p2Dir });
            await store.createTask({ projectId: p1.id, title: "Task 1", description: "test" });
            await store.createTask({ projectId: p2.id, title: "Task 2", description: "test" });

            const p1Tasks = await store.listTasks(p1.id);
            expect(p1Tasks).toHaveLength(1);
            expect(p1Tasks[0].title).toBe("Task 1");
        });

        it("updates tasks", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Original",
                description: "test",
            });
            const updated = await store.updateTask(task.id, {
                title: "Updated",
                notes: "some notes",
            });
            expect(updated.title).toBe("Updated");
            expect(updated.notes).toBe("some notes");
        });

        it("persists explicit worktree metadata on create and update", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Worktree task",
                description: "test",
                worktree: {
                    enabled: true,
                    path: join(projectDir, ".worktrees", "worktree-task"),
                    branch: "task/worktree-task",
                    pr: null,
                },
            });

            expect(task.worktree).toEqual({
                enabled: true,
                path: join(projectDir, ".worktrees", "worktree-task"),
                branch: "task/worktree-task",
                pr: null,
            });

            const updated = await store.updateTask(task.id, {
                worktree: {
                    enabled: true,
                    path: join(projectDir, ".worktrees", "renamed"),
                    branch: "task/renamed",
                    pr: null,
                },
            });

            expect(updated.worktree).toEqual({
                enabled: true,
                path: join(projectDir, ".worktrees", "renamed"),
                branch: "task/renamed",
                pr: null,
            });
            expect((await store.getTask(task.id))?.worktree).toEqual(updated.worktree);
        });

        it("persists session history independently from the live PTY", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });

            await store.appendSessionOutput(task.id, "session-1", 1, "hello");
            await store.appendSessionOutput(task.id, "session-1", 2, " world");

            expect(await store.getSessionHistory(task.id, "session-1")).toEqual({
                data: "hello world",
                lastSequence: 2,
            });
        });

        it("archives tasks", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });
            await store.archiveTask(task.id);

            const active = await store.listTasks();
            expect(active).toHaveLength(0);

            const archived = await store.listArchived();
            expect(archived).toHaveLength(1);
            expect(archived[0].status).toBe("archived");
            expect(archived[0].archivedAt).toBeTruthy();
        });

        it("deletes tasks", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });
            await store.appendSessionOutput(task.id, "session-1", 1, "history");
            await store.deleteTask(task.id);

            const tasks = await store.listTasks();
            expect(tasks).toEqual([]);
            expect(await store.getSessionHistory(task.id, "session-1")).toEqual({
                data: "",
                lastSequence: 0,
            });
        });

        it("keeps unparsable task files during project removal", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Corrupt me",
                description: "test",
            });
            const taskFile = join(tempDir, "tasks", `${task.id}.json`);

            await writeFile(taskFile, "{bad json");
            await store.removeProject(project.id);

            expect(await store.listProjects()).toEqual([]);
            // An unparsable file has no readable projectId, so removing a project
            // cannot prove the file belongs to it. Reaping it here is how real
            // tasks used to be destroyed; leave it for a human to inspect.
            expect(await readFile(taskFile, "utf-8")).toBe("{bad json");
        });
    });

    describe("durable session recovery", () => {
        it("marks stale agent sessions interrupted and removes stale non-agent sessions", async () => {
            const projectDir = await createProjectDir("recovery");
            const project = await store.addProject({ name: "recovery", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });
            const createdAt = new Date().toISOString();
            await store.updateTask(task.id, {
                sessions: [
                    {
                        id: "agent-main",
                        type: "codex",
                        label: "Codex",
                        createdAt,
                        instance: "main",
                        bootId: "old-boot",
                        state: "live",
                        nativeSessionId: "native-1",
                    },
                    {
                        id: "shell-main",
                        type: "shell",
                        label: "Shell",
                        createdAt,
                        instance: "main",
                        bootId: "old-boot",
                    },
                    {
                        id: "agent-dev",
                        type: "claude",
                        label: "Claude",
                        createdAt,
                        instance: "dev-main",
                        bootId: "dev-boot",
                        state: "live",
                    },
                ],
            });

            await store.reconcileInterruptedSessions("main", "new-boot");

            const sessions = (await store.getTask(task.id))!.sessions;
            expect(sessions.map((session) => session.id)).toEqual(["agent-main", "agent-dev"]);
            expect(sessions[0].state).toBe("interrupted");
            expect(sessions[0].nativeSessionId).toBe("native-1");
            expect(sessions[1].state).toBe("live");
        });

        it("persists master sessions across TaskStore instances", async () => {
            const masterSessionsFile = join(tempDir, "sessions", "main", "master.json");
            const first = new TaskStore({
                projectsFile: join(tempDir, "projects.json"),
                tasksDir: join(tempDir, "tasks"),
                archiveDir: join(tempDir, "archive"),
                sessionLogsDir: join(tempDir, "session-logs"),
                taskLogsDir: join(tempDir, "task-logs"),
                masterSessionsFile,
            });
            await first.init();
            await first.addMasterSession({
                id: "master-agent",
                type: "claude",
                label: "Claude",
                createdAt: new Date().toISOString(),
                instance: "main",
                bootId: "boot-1",
                nativeSessionId: "master-native",
            });

            const second = new TaskStore({
                projectsFile: join(tempDir, "projects.json"),
                tasksDir: join(tempDir, "tasks"),
                archiveDir: join(tempDir, "archive"),
                sessionLogsDir: join(tempDir, "session-logs"),
                taskLogsDir: join(tempDir, "task-logs"),
                masterSessionsFile,
            });
            await second.init();
            expect(second.getMasterSessions()).toHaveLength(1);
            expect(second.getMasterSessions()[0].nativeSessionId).toBe("master-native");
        });

        it("drops remote control sessions instead of offering them for restore", async () => {
            const remoteAgent = (id: string, bootId: string) => ({
                id,
                type: "claude" as const,
                label: "Remote Agent",
                createdAt: new Date().toISOString(),
                instance: "main",
                bootId,
                state: "live" as const,
                nativeSessionId: id,
                remoteControl: true,
            });
            await store.addMasterSession(remoteAgent("remote-crashed", "old-boot"));
            await store.addMasterSession(remoteAgent("remote-quitting", "current-boot"));
            await store.addMasterSession({
                id: "master-agent",
                type: "claude",
                label: "Claude",
                createdAt: new Date().toISOString(),
                instance: "main",
                bootId: "current-boot",
                state: "live",
                nativeSessionId: "master-agent",
            });

            await store.reconcileInterruptedSessions("main", "current-boot");
            expect(store.getMasterSessions().map((session) => session.id)).toEqual([
                "remote-quitting",
                "master-agent",
            ]);

            await store.markBootSessionsInterrupted("main", "current-boot");
            const remaining = store.getMasterSessions();
            expect(remaining.map((session) => session.id)).toEqual(["master-agent"]);
            expect(remaining[0].state).toBe("interrupted");
        });

        it("keeps concurrent session updates from two backend stores", async () => {
            const projectDir = await createProjectDir("shared-store");
            const project = await store.addProject({ name: "shared", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });
            const second = new TaskStore({
                projectsFile: join(tempDir, "projects.json"),
                tasksDir: join(tempDir, "tasks"),
                archiveDir: join(tempDir, "archive"),
                sessionLogsDir: join(tempDir, "session-logs-2"),
                taskLogsDir: join(tempDir, "task-logs"),
            });
            await second.init();
            const makeSession = (id: string) => ({
                id,
                type: "claude" as const,
                label: "Claude",
                createdAt: new Date().toISOString(),
                instance: id,
            });

            await Promise.all([
                store.updateTask(task.id, (current) => ({
                    sessions: [...current.sessions, makeSession("main")],
                })),
                second.updateTask(task.id, (current) => ({
                    sessions: [...current.sessions, makeSession("dev-main")],
                })),
            ]);

            expect(
                (await store.getTask(task.id))?.sessions.map((session) => session.id).sort(),
            ).toEqual(["dev-main", "main"]);
        });
    });

    describe("clearAllSessions", () => {
        it("only clears sessions matching the given instanceId", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });

            await store.updateTask(task.id, {
                sessions: [
                    {
                        id: "s1",
                        type: "claude",
                        label: "A",
                        createdAt: new Date().toISOString(),
                        instance: "main",
                    },
                    {
                        id: "s2",
                        type: "claude",
                        label: "B",
                        createdAt: new Date().toISOString(),
                        instance: "dev-feature",
                    },
                    { id: "s3", type: "claude", label: "C", createdAt: new Date().toISOString() },
                ],
            });
            await store.updateProject(project.id, {
                sessions: [
                    {
                        id: "s4",
                        type: "shell",
                        label: "D",
                        createdAt: new Date().toISOString(),
                        instance: "main",
                    },
                    {
                        id: "s5",
                        type: "shell",
                        label: "E",
                        createdAt: new Date().toISOString(),
                        instance: "dev-feature",
                    },
                ],
            });

            await store.clearAllSessions("main");

            const updatedTask = await store.getTask(task.id);
            expect(updatedTask!.sessions).toHaveLength(1);
            expect(updatedTask!.sessions[0].id).toBe("s2");

            const projects = await store.listProjects();
            const updatedProject = projects.find((p) => p.id === project.id)!;
            expect(updatedProject.sessions).toHaveLength(1);
            expect(updatedProject.sessions[0].id).toBe("s5");
        });

        it("clears all sessions when no instanceId is provided", async () => {
            const projectDir = await createProjectDir("test");
            const project = await store.addProject({ name: "test", path: projectDir });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "test",
            });

            await store.updateTask(task.id, {
                sessions: [
                    {
                        id: "s1",
                        type: "claude",
                        label: "A",
                        createdAt: new Date().toISOString(),
                        instance: "main",
                    },
                ],
            });

            await store.clearAllSessions();

            const updatedTask = await store.getTask(task.id);
            expect(updatedTask!.sessions).toHaveLength(0);
        });
    });

    describe("session history move", () => {
        const logPath = (ownerId: string, sessionId: string) =>
            join(tempDir, "session-logs", `${ownerId}--${sessionId}.jsonl`);
        const exists = (path: string) =>
            stat(path).then(
                () => true,
                () => false,
            );

        it("renames the log so history and later appends follow the session", async () => {
            await store.appendSessionOutput("task-a", "s1", 1, "before\r\n");

            await store.moveSessionHistory("task-a", "task-b", "s1");
            await store.appendSessionOutput("task-b", "s1", 2, "after\r\n");

            expect(await exists(logPath("task-a", "s1"))).toBe(false);
            const history = await store.getSessionHistory("task-b", "s1");
            expect(history.data).toBe("before\r\nafter\r\n");
            expect(history.lastSequence).toBe(2);
        });

        it("treats a missing source log as nothing to move", async () => {
            await store.moveSessionHistory("task-a", "task-b", "missing");

            expect(await exists(logPath("task-b", "missing"))).toBe(false);
        });

        it("copies the log and clears the source where the storage refuses renames", async () => {
            const refused = () =>
                Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }));
            // macOS File Provider (Dropbox): writes work, rename and unlink do not.
            const fileProvider = new TaskStore(
                {
                    projectsFile: join(tempDir, "projects.json"),
                    tasksDir: join(tempDir, "tasks"),
                    archiveDir: join(tempDir, "archive"),
                    sessionLogsDir: join(tempDir, "session-logs"),
                    taskLogsDir: join(tempDir, "task-logs"),
                },
                {
                    writeFile: (path, data) => writeFile(path, data),
                    rename: refused,
                    unlink: refused,
                },
            );
            await fileProvider.appendSessionOutput("task-a", "s1", 1, "before\r\n");

            await fileProvider.moveSessionHistory("task-a", "task-b", "s1");
            await fileProvider.appendSessionOutput("task-b", "s1", 2, "after\r\n");

            expect(await readFile(logPath("task-a", "s1"), "utf-8")).toBe("");
            const history = await fileProvider.getSessionHistory("task-b", "s1");
            expect(history.data).toBe("before\r\nafter\r\n");
            expect(history.lastSequence).toBe(2);
        });

        it("waits for an append already queued on the source log", async () => {
            const pending = store.appendSessionOutput("task-a", "s1", 1, "queued\r\n");
            const moved = store.moveSessionHistory("task-a", "task-b", "s1");
            await Promise.all([pending, moved]);

            expect(await exists(logPath("task-a", "s1"))).toBe(false);
            expect((await store.getSessionHistory("task-b", "s1")).data).toBe("queued\r\n");
        });
    });

    describe("owner locks", () => {
        it("serializes work on a shared key and not on disjoint keys", async () => {
            const seen: string[] = [];
            let releaseFirst!: () => void;
            const gate = new Promise<void>((resolve) => {
                releaseFirst = resolve;
            });
            const first = store.withOwnerLocks(["task:a", "task:b"], async () => {
                await gate;
                seen.push("move");
            });
            const second = store.withOwnerLocks(["task:b"], async () => {
                seen.push("archive b");
            });
            const third = store.withOwnerLocks(["task:c"], async () => {
                seen.push("archive c");
            });
            await third;
            expect(seen).toEqual(["archive c"]);
            releaseFirst();
            await Promise.all([first, second]);
            expect(seen).toEqual(["archive c", "move", "archive b"]);
        });

        it("does not deadlock on opposite key orders", async () => {
            await Promise.all([
                store.withOwnerLocks(["task:a", "task:b"], async () => {}),
                store.withOwnerLocks(["task:b", "task:a"], async () => {}),
            ]);
        });
    });

    describe("master session writes", () => {
        let failWrites = false;
        const operations: FileOperations = {
            writeFile: (path, data) => writeFile(path, data),
            // EIO, not EACCES: a permission error would take the in-place fallback.
            rename: (from, to) =>
                failWrites
                    ? Promise.reject(Object.assign(new Error("disk full"), { code: "EIO" }))
                    : rename(from, to),
            unlink: (path) => unlink(path),
        };
        const masterRef = (id: string, bootId = "boot-1") => ({
            id,
            type: "claude" as const,
            label: "Claude",
            createdAt: "2026-10-03T00:00:00.000Z",
            instance: "main",
            bootId,
            state: "live" as const,
            nativeSessionId: `${id}-native`,
        });
        let masterFile: string;
        let master: TaskStore;

        beforeEach(async () => {
            failWrites = false;
            masterFile = join(tempDir, "sessions", "main", "master.json");
            master = new TaskStore(
                {
                    projectsFile: join(tempDir, "projects.json"),
                    tasksDir: join(tempDir, "tasks"),
                    archiveDir: join(tempDir, "archive"),
                    sessionLogsDir: join(tempDir, "session-logs"),
                    taskLogsDir: join(tempDir, "task-logs"),
                    masterSessionsFile: masterFile,
                },
                operations,
            );
            await master.init();
        });

        const onDisk = async () => JSON.parse(await readFile(masterFile, "utf-8")) as unknown;

        it("leaves the cache as on disk when a write fails", async () => {
            await master.addMasterSession(masterRef("kept"));
            failWrites = true;

            await expectRejects(master.addMasterSession(masterRef("added")), "disk full");
            expect(master.getMasterSessions()).toEqual([masterRef("kept")]);
            await expectRejects(master.removeMasterSession("kept"), "disk full");
            expect(master.getMasterSessions()).toEqual([masterRef("kept")]);
            await expectRejects(
                master.updateMasterSession("kept", { label: "Renamed" }),
                "disk full",
            );
            expect(master.getMasterSessions()).toEqual([masterRef("kept")]);
            expect(await onDisk()).toEqual([masterRef("kept")]);
        });

        it("leaves the cache as on disk when a reconcile write fails", async () => {
            await master.addMasterSession(masterRef("stale", "old-boot"));
            failWrites = true;

            await expectRejects(
                master.reconcileInterruptedSessions("main", "new-boot"),
                "disk full",
            );
            expect(master.getMasterSessions()).toEqual([masterRef("stale", "old-boot")]);
            expect(await onDisk()).toEqual([masterRef("stale", "old-boot")]);
        });
    });

    describe("repairing an unfinished move", () => {
        const ref = (id: string) => ({
            id,
            type: "claude" as const,
            label: "Claude",
            createdAt: new Date().toISOString(),
            instance: "main",
            bootId: "old-boot",
            state: "live" as const,
            nativeSessionId: id,
        });

        async function twoTasks() {
            const projectDir = await createProjectDir("repair");
            const project = await store.addProject({ name: "repair", path: projectDir });
            const a = await store.createTask({
                projectId: project.id,
                title: "A",
                description: "",
            });
            const b = await store.createTask({
                projectId: project.id,
                title: "B",
                description: "",
            });
            return { a, b };
        }

        it("keeps the copy whose log exists when two owners list a session", async () => {
            const { a, b } = await twoTasks();
            await store.updateTask(a.id, { sessions: [ref("s1")] });
            await store.updateTask(b.id, { sessions: [ref("s1")] });
            await store.appendSessionOutput(b.id, "s1", 1, "moved\r\n");

            await store.repairMovedSessions("main");

            expect((await store.getTask(a.id))?.sessions).toEqual([]);
            expect((await store.getTask(b.id))?.sessions.map((s) => s.id)).toEqual(["s1"]);
        });

        it("ignores the empty log a refused rename leaves at the source", async () => {
            const { a, b } = await twoTasks();
            await store.updateTask(a.id, { sessions: [ref("s1")] });
            await store.updateTask(b.id, { sessions: [ref("s1")] });
            await writeFile(join(tempDir, "session-logs", `${a.id}--s1.jsonl`), "");
            await store.appendSessionOutput(b.id, "s1", 1, "moved\r\n");

            await store.repairMovedSessions("main");

            expect((await store.getTask(a.id))?.sessions).toEqual([]);
            expect((await store.getTask(b.id))?.sessions.map((s) => s.id)).toEqual(["s1"]);
        });

        it("re-files a log under the one owner that lists its session", async () => {
            const { a, b } = await twoTasks();
            await store.updateTask(a.id, { sessions: [ref("s1")] });
            await store.appendSessionOutput(b.id, "s1", 1, "renamed early\r\n");

            await store.repairMovedSessions("main");

            expect((await store.getSessionHistory(a.id, "s1")).data).toBe("renamed early\r\n");
            expect(await store.sweepOrphanSessionLogs()).toBe(0);
        });

        describe("knownSessionIds", () => {
            beforeEach(async () => {
                const { a, b } = await twoTasks();
                await store.updateTask(a.id, { sessions: [ref("active")] });
                await store.updateTask(b.id, { sessions: [ref("archived")] });
                await store.archiveTask(b.id);
                await store.updateProject(a.projectId, () => ({ sessions: [ref("in-project")] }));
                await store.addMasterSession(ref("in-master"));
            });

            it("names the sessions of every owner", async () => {
                expect([...((await store.knownSessionIds()) ?? [])].sort()).toEqual([
                    "active",
                    "archived",
                    "in-master",
                    "in-project",
                ]);
            });

            for (const file of [
                "projects.json",
                join("tasks", "torn.json"),
                join("archive", "torn.json"),
                "master.json",
            ]) {
                it(`says nothing when ${file} can't be parsed`, async () => {
                    await writeFile(join(tempDir, file), '[{"id": "to');
                    const restarted = newStore();
                    await restarted.init();
                    expect(await restarted.knownSessionIds()).toBeNull();
                });
            }
        });

        it("leaves other instances' refs alone", async () => {
            const { a, b } = await twoTasks();
            await store.updateTask(a.id, { sessions: [{ ...ref("s1"), instance: "dev-x" }] });
            await store.updateTask(b.id, { sessions: [{ ...ref("s1"), instance: "dev-x" }] });

            await store.repairMovedSessions("main");

            expect((await store.getTask(a.id))?.sessions).toHaveLength(1);
            expect((await store.getTask(b.id))?.sessions).toHaveLength(1);
        });
    });
});

describe("TaskStore.reorderProjects", () => {
    let store: TaskStore;
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-test-")));
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await store.init();
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    async function addReorderProject(name: string): Promise<string> {
        const dir = join(tempDir, name);
        await mkdir(dir, { recursive: true });
        const project = await store.addProject({ name, path: dir });
        return project.id;
    }

    it("persists the requested order and returns the new full list", async () => {
        const a = await addReorderProject("a");
        const b = await addReorderProject("b");
        const c = await addReorderProject("c");

        const returned = await store.reorderProjects([c, a, b]);
        expect(returned.map((p) => p.id)).toEqual([c, a, b]);

        const ids = (await store.listProjects()).map((p) => p.id);
        expect(ids).toEqual([c, a, b]);
    });

    it("appends projects missing from orderedIds", async () => {
        const a = await addReorderProject("a");
        const b = await addReorderProject("b");
        const c = await addReorderProject("c");

        await store.reorderProjects([c]);

        const ids = (await store.listProjects()).map((p) => p.id);
        expect(ids).toEqual([c, a, b]);
    });
});
