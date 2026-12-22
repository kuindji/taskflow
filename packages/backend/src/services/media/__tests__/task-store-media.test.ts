import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { SessionRef } from "@taskflow/shared";
import { expectRejects } from "../../../../tests/expect-rejects";
import { TaskStore } from "../../task-store";
import { createMediaStore, type MediaStore } from "../media-store";

async function exists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
}

describe("TaskStore removes session media stores", () => {
    let tempDir: string;
    let projectPath: string;
    let media: MediaStore;
    let store: TaskStore;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-task-media-")));
        projectPath = join(tempDir, "project");
        await mkdir(projectPath, { recursive: true });
        media = createMediaStore(tempDir, "main");
        await media.init();
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
            masterSessionsFile: join(tempDir, "master.json"),
            mediaStore: media,
        });
        await store.init();
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    function ref(id: string): SessionRef {
        return {
            id,
            type: "claude",
            mode: "sdk",
            label: "Claude",
            createdAt: "2026-12-18T10:00:00.000Z",
            instance: "main",
            state: "live",
            cwd: projectPath,
        };
    }

    async function seedMedia(sessionId: string): Promise<string> {
        await mkdir(join(media.sessionDir(sessionId), "tool"), { recursive: true });
        await writeFile(media.path(sessionId, "tool", "img-1.png"), "png");
        return media.sessionDir(sessionId);
    }

    async function makeTask(title: string, sessions: SessionRef[]) {
        const path = join(projectPath, title);
        await mkdir(path);
        const project = await store.addProject({ name: `p-${title}`, path });
        const task = await store.createTask({ projectId: project.id, title, description: "" });
        await store.updateTask(task.id, { sessions });
        return { project, task };
    }

    test("single-session deletion removes its store", async () => {
        const { task } = await makeTask("single", [ref("s-single")]);
        const dir = await seedMedia("s-single");
        await store.deleteSessionHistory(task.id, "s-single");
        expect(await exists(dir)).toBe(false);
    });

    test("deleting a task whose session never wrote a transcript removes its store", async () => {
        const { task } = await makeTask("no-transcript", [ref("s-quiet")]);
        const dir = await seedMedia("s-quiet");
        const other = await seedMedia("s-other");
        await store.deleteTask(task.id);
        expect(await exists(dir)).toBe(false);
        expect(await exists(other)).toBe(true);
    });

    for (const [what, remove] of [
        ["task", (taskId: string) => store.deleteTask(taskId)],
        ["project", (_: string, projectId: string) => store.removeProject(projectId)],
    ] as const) {
        test(`deleting a ${what} spares a chat only an outdated archived copy names`, async () => {
            const { task, project } = await makeTask("copy", [ref("s-moved")]);
            const { task: target } = await makeTask("target", []);
            const dir = await seedMedia("s-moved");
            // What an unarchive that was cut short leaves.
            const active = await readFile(join(tempDir, "tasks", `${task.id}.json`), "utf-8");
            await store.archiveTask(task.id);
            await writeFile(join(tempDir, "tasks", `${task.id}.json`), active);
            await store.updateTask(task.id, { sessions: [] });
            await store.updateTask(target.id, { sessions: [ref("s-moved")] });
            await remove(task.id, project.id);
            expect(await store.getArchived(task.id)).toBeNull();
            expect(await exists(dir)).toBe(true);
        });
    }

    test("a project that can't be removed keeps the media of its chats", async () => {
        const { project } = await makeTask("stays", []);
        await store.updateProject(project.id, { sessions: [ref("s-project")] });
        const dir = await seedMedia("s-project");
        const listProjects = store.listProjects.bind(store);
        // Fails once it is about to be rewritten.
        store.deleteTask = async () => {
            store.listProjects = () => Promise.reject(new Error("locked"));
        };
        await expectRejects(store.removeProject(project.id), "locked");
        store.listProjects = listProjects;
        expect((await store.getProject(project.id))?.sessions).toHaveLength(1);
        expect(await exists(dir)).toBe(true);
    });

    test("deleting an archived task removes its sessions' stores", async () => {
        const { task } = await makeTask("archived", [ref("s-arch")]);
        const dir = await seedMedia("s-arch");
        await store.archiveTask(task.id);
        await store.deleteArchived(task.id);
        expect(await exists(dir)).toBe(false);
    });

    test("removing a project removes the stores of its sessions and its tasks' sessions", async () => {
        const { project } = await makeTask("in-project", [ref("s-task")]);
        await store.updateProject(project.id, { sessions: [ref("s-project")] });
        const taskDir = await seedMedia("s-task");
        const projectDir = await seedMedia("s-project");
        await store.removeProject(project.id);
        expect(await exists(taskDir)).toBe(false);
        expect(await exists(projectDir)).toBe(false);
    });

    test("the boot sweep removes an unreferenced old store and keeps a referenced one", async () => {
        await makeTask("kept", [ref("s-kept")]);
        const old = new Date(Date.now() - 2 * 86_400_000);
        const kept = await seedMedia("s-kept");
        const orphan = await seedMedia("s-orphan");
        const recent = await seedMedia("s-recent");
        for (const dir of [kept, orphan]) {
            await utimes(join(dir, "tool"), old, old);
            await utimes(dir, old, old);
        }
        await store.sweepOrphanSessionLogs();
        expect(await exists(kept)).toBe(true);
        expect(await exists(orphan)).toBe(false);
        expect(await exists(recent)).toBe(true);
    });

    test("global cleanup removes every store of this instance", async () => {
        await makeTask("global", [ref("s-g")]);
        const dir = await seedMedia("s-g");
        await store.clearAllSessions("main");
        expect(await exists(dir)).toBe(false);
    });
});
