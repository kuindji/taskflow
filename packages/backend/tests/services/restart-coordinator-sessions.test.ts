import { afterEach, expect, it } from "bun:test";
import { rm } from "fs/promises";
import { join } from "path";
import { DataDirGate } from "../../src/services/data-dir-gate";
import { createRestartCoordinator } from "../../src/services/restart-coordinator";
import { RestartResumeFile } from "../../src/services/restart-resume-file";
import { deferred } from "../deferred";
import { expectRejects } from "../expect-rejects";
import { createSdkSessionHarness } from "../fake-sdk";

let tempDir: string | undefined;

afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
});

/** The coordinator over the real lifecycle and chat manager, with a fake agent. */
async function setUp(reuse?: string) {
    const harness = await createSdkSessionHarness("restart-coordinator-", { tempDir: reuse });
    tempDir = harness.tempDir;
    const { lifecycle, sdkManager, store, ptyManager } = harness;
    const gate = new DataDirGate();
    const file = new RestartResumeFile(join(harness.tempDir, "restart-resume.json"));
    let shutdown: Promise<void> | undefined;
    const coordinator = createRestartCoordinator({
        chats: sdkManager,
        sessions: lifecycle,
        scheduler: { listRuns: () => [], setHeld: () => {} },
        scheduleName: async () => null,
        listDevServerPids: async () => new Map(),
        countDevServers: () => 0,
        isProcessAlive: () => true,
        listTerminals: () => ptyManager.list(),
        gate,
        resumer: {
            pause: async () => {},
            unpause: () => {},
            unfinishedEntries: () => [],
            openReports: () => [],
        },
        file,
        limits: { forcedDrainMs: 100 },
        startShutdown: () => {
            shutdown = lifecycle.prepareForShutdown();
        },
    });

    /** Holds up whoever writes a task next, `skip` writes later, once it is saved. */
    function pauseAfterTaskWrite(skip = 0) {
        let left = skip;
        const reached = deferred();
        const go = deferred();
        const updateTask = store.updateTask.bind(store);
        store.updateTask = async (...args) => {
            const task = await updateTask(...args);
            if (left-- > 0) return task;
            store.updateTask = updateTask;
            reached.resolve();
            await go.promise;
            return task;
        };
        return { reached: reached.promise, go: go.resolve };
    }

    return { ...harness, gate, file, coordinator, pauseAfterTaskWrite, stopped: () => shutdown };
}

async function addTask({ store, projectPath }: Awaited<ReturnType<typeof setUp>>) {
    const project = await store.addProject({ name: "p", path: projectPath });
    return store.createTask({
        projectId: project.id,
        title: "Task",
        description: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
    });
}

it("a create that is about to publish during a forced commit fails and isn't listed", async () => {
    const t = await setUp();
    const task = await addTask(t);
    const create = (label: string) =>
        t.gate.run(() =>
            t.lifecycle.createSession({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                label,
            }),
        );
    const live = await create("Live");
    // It has written its ref and isn't published yet.
    const { reached, go } = t.pauseAfterTaskWrite();
    const created = expectRejects(create("New"), "Session launch was cancelled");
    await reached;

    // It goes on while the list is being saved, before the restart has won.
    const writePending = t.file.writePending.bind(t.file);
    t.file.writePending = async (list) => {
        await writePending(list);
        go();
        await created;
        expect(t.stopped()).toBeUndefined();
    };
    expect(await t.coordinator.commit("w1", { force: true, withoutList: false })).toEqual({
        outcome: "committed",
    });
    await t.stopped();

    expect((await t.file.read())?.entries.map((e) => [e.sessionId, e.label])).toEqual([
        [live, "Live"],
    ]);
    const saved = await t.store.getTask(task.id);
    expect(saved?.sessions.map((s) => [s.id, s.state])).toEqual([[live, "interrupted"]]);
});

it("a resume that is about to publish during a forced commit fails and is listed", async () => {
    const before = await setUp();
    const task = await addTask(before);
    const sessionId = await before.lifecycle.createSession({
        owner: { taskId: task.id },
        type: "claude",
        mode: "sdk",
        label: "Resumed",
    });
    await before.lifecycle.prepareForShutdown();

    const t = await setUp(before.tempDir);
    // It has written its ref and isn't published yet.
    const { reached, go } = t.pauseAfterTaskWrite();
    const resumed = expectRejects(
        t.gate.run(() => t.lifecycle.resumeSession(sessionId)),
        "Session launch was cancelled",
    );
    await reached;
    const writePending = t.file.writePending.bind(t.file);
    t.file.writePending = async (list) => {
        await writePending(list);
        go();
        await resumed;
        expect(t.stopped()).toBeUndefined();
    };
    expect(await t.coordinator.commit("w1", { force: true, withoutList: false })).toEqual({
        outcome: "committed",
    });
    await t.stopped();

    expect((await t.file.read())?.entries).toMatchObject([
        { sessionId, label: "Resumed", cutOff: false, queueHeld: true },
    ]);
    const saved = await t.store.getTask(task.id);
    expect(saved?.sessions.map((s) => [s.id, s.state])).toEqual([[sessionId, "interrupted"]]);
});

it("a chat that is being moved during a forced commit is listed", async () => {
    const t = await setUp();
    const source = await addTask(t);
    const destination = await t.store.createTask({
        projectId: source.projectId,
        title: "Destination",
        description: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
    });
    const sessionId = await t.lifecycle.createSession({
        owner: { taskId: source.id },
        type: "claude",
        mode: "sdk",
        label: "Moved",
    });
    // Added to its new task and gone from the old one, which is still noted as its owner.
    const { reached, go } = t.pauseAfterTaskWrite(1);
    const moved = t.gate.run(() => t.lifecycle.moveSession(sessionId, { taskId: destination.id }));
    await reached;
    expect(await t.coordinator.commit("w1", { force: true, withoutList: false })).toEqual({
        outcome: "committed",
    });
    go();
    await moved;
    await t.stopped();

    expect((await t.file.read())?.entries).toMatchObject([{ sessionId, label: "Moved" }]);
    const saved = await t.store.getTask(destination.id);
    expect(saved?.sessions.map((s) => [s.id, s.state])).toEqual([[sessionId, "interrupted"]]);
});

it("a failed commit lets new chats start again", async () => {
    const t = await setUp();
    const task = await addTask(t);
    const create = () =>
        t.lifecycle.createSession({ owner: { taskId: task.id }, type: "claude", mode: "sdk" });
    await create();
    t.file.writePending = async () => {
        await expectRejects(create(), "Taskflow is restarting. Try again in a moment.");
        throw new Error("disk full");
    };
    expect(await t.coordinator.commit("w1", { force: false, withoutList: false })).toEqual({
        outcome: "save-failed",
        message: "disk full",
    });
    await create();
    expect((await t.coordinator.status()).totalChats).toBe(2);
    await t.lifecycle.prepareForShutdown();
});
