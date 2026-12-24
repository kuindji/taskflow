import { afterEach, expect, it } from "bun:test";
import { rm } from "fs/promises";
import { join } from "path";
import { MSG, type SessionOwnerRef } from "@taskflow/shared";
import { NotificationStore } from "../../src/services/notification-store";
import { notify } from "../../src/services/notify";
import { RestartResumeFile } from "../../src/services/restart-resume-file";
import type { RestartResumeList } from "../../src/services/restart-resume-file";
import { createRestartResumer } from "../../src/services/restart-resumer";
import { expectRejects } from "../expect-rejects";
import { createSdkSessionHarness } from "../fake-sdk";

let tempDir: string | undefined;

afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
});

/** The resumer over the real lifecycle and chat manager, with a fake agent. */
async function boot(reuse?: string) {
    const harness = await createSdkSessionHarness("restart-resumer-", { tempDir: reuse });
    tempDir = harness.tempDir;
    const { lifecycle, sdkManager, store, broadcasts } = harness;
    const file = new RestartResumeFile(join(harness.tempDir, "restart-resume.json"));
    const notifications = new NotificationStore(join(harness.tempDir, "notifications.json"));
    const resumer = createRestartResumer({
        file,
        sessions: lifecycle,
        chats: sdkManager,
        projectIdOfTask: async (taskId) => (await store.getTask(taskId))?.projectId ?? null,
        notify: (n) => notify(notifications, (event) => broadcasts.push(event), n),
    });
    await resumer.load();
    const create = (owner: SessionOwnerRef, label: string) =>
        lifecycle.createSession({ owner, type: "claude", mode: "sdk", label });
    const saveList = async (entries: Partial<RestartResumeList["entries"][number]>[]) => {
        await file.writePending({
            id: "list",
            reports: [],
            entries: entries.map((entry) => ({
                sessionId: "",
                label: "",
                cutOff: false,
                queueHeld: false,
                queued: false,
                unread: false,
                startedBySessionId: null,
                heldChats: [],
                tried: false,
                ...entry,
            })),
        });
        file.activatePending();
    };
    return { ...harness, file, notifications, resumer, create, saveList };
}

async function addTask({ store, projectPath }: Awaited<ReturnType<typeof boot>>) {
    const project = await store.addProject({ name: "p", path: projectPath });
    return store.createTask({
        projectId: project.id,
        title: "Task",
        description: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
    });
}

it("resumes chats with their queue, gives a slow agent more time and restores the parent", async () => {
    const before = await boot();
    const task = await addTask(before);
    const parent = await before.create({ taskId: task.id }, "Parent");
    const child = await before.create({ taskId: task.id }, "Child");
    before.sdkManager.setSendingHeld(true);
    await before.sdkManager.sendPrompt(child, "first message");
    await before.lifecycle.prepareForShutdown();
    await before.saveList([
        { sessionId: parent, cutOff: true, heldChats: [child] },
        { sessionId: child, queued: true, startedBySessionId: parent },
    ]);

    const t = await boot(before.tempDir);
    await t.resumer.start();
    const promptsOf = (id: string) =>
        t.driver.instances.find((i) => i.ctx.sessionId === id)?.handle.prompts;
    const deadline = Date.now() + 2_000;
    while (!promptsOf(child)?.length && Date.now() < deadline) await Bun.sleep(5);

    expect(promptsOf(child)).toEqual(["first message"]);
    expect(promptsOf(parent)).toHaveLength(1);
    expect(promptsOf(parent)?.[0]).toMatch(
        /^Taskflow restarted and stopped you .*\n\nTaskflow has restarted\. The chats you started are running now: Child\.$/s,
    );
    expect(t.driver.instances.map((i) => i.ctx.startTimeoutMs)).toEqual([60_000, 60_000]);
    expect(t.sdkManager.getStartedBy(child)).toBe(parent);
    expect(await t.file.read()).toBeNull();
    expect(await t.notifications.list()).toEqual([]);
});

it("tells a chat to go on before it gets a late answer to a key request", async () => {
    const before = await boot();
    const task = await addTask(before);
    const chat = await before.create({ taskId: task.id }, "Chat");
    const { onEvent } = before.driver.last().callbacks;
    onEvent({ type: "turn.started", turnId: "t1", startedAt: new Date().toISOString() });
    await before.sdkManager.openSecretRequest(chat, "r1", { label: "TEST_KEY", reason: "Why" });
    await before.sdkManager.changeSecretRequest(chat, "r1", (request) => ({
        ...request,
        status: "declined",
        delivery: "queued",
    }));
    await before.lifecycle.prepareForShutdown();
    await before.saveList([{ sessionId: chat, cutOff: true }]);

    const t = await boot(before.tempDir);
    await t.resumer.start();
    const { prompts } = t.driver.last().handle;
    const deadline = Date.now() + 2_000;
    while (prompts.length < 2 && Date.now() < deadline) await Bun.sleep(5);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toStartWith("Taskflow restarted");
    expect(prompts[1]).toStartWith("[request_secret r1] TEST_KEY: declined");
});

it("names a Master chat that doesn't start, and leaves it to be resumed by hand", async () => {
    const before = await boot();
    const sessionId = await before.create({ master: true }, "Master chat");
    await before.lifecycle.prepareForShutdown();
    await before.saveList([{ sessionId }]);

    const t = await boot(before.tempDir);
    t.driver.beforeStart = () => Promise.reject(new Error("no login"));
    await t.resumer.start();
    const created = t.broadcasts.filter((event) => event.type === MSG.NOTIFICATION_CREATED);
    expect(created).toHaveLength(1);
    expect(created[0]?.payload).toMatchObject({
        notification: {
            projectId: "",
            sessionId,
            message: "Couldn't resume 1 chat after the restart: Master chat.",
        },
    });
    t.driver.beforeStart = null;
    expect(await t.lifecycle.resumeSession(sessionId)).toBe(sessionId);
    // A Resume by hand has the driver's own limit.
    expect(t.driver.last().ctx.startTimeoutMs).toBeUndefined();
});

it("reports a chat whose agent ends before the hand-off, but not one that is closed", async () => {
    const before = await boot();
    const task = await addTask(before);
    const dies = await before.create({ taskId: task.id }, "Dies");
    const closed = await before.create({ taskId: task.id }, "Closed");
    await before.lifecycle.prepareForShutdown();
    await before.saveList([{ sessionId: dies }, { sessionId: closed }]);

    const t = await boot(before.tempDir);
    t.sdkManager.setSendingHeld(true);
    const done = t.resumer.start();
    const deadline = Date.now() + 2_000;
    while (t.driver.instances.length < 2 && Date.now() < deadline) await Bun.sleep(5);
    await Bun.sleep(30);
    await t.lifecycle.closeClientSession(closed);
    t.driver.instances.find((i) => i.ctx.sessionId === dies)?.callbacks.onExit(1);
    await Bun.sleep(30);
    t.sdkManager.setSendingHeld(false);
    t.resumer.unpause();
    await done;
    expect(await t.notifications.list()).toMatchObject([
        {
            projectId: task.projectId,
            taskId: task.id,
            message: "Couldn't resume 1 chat after the restart: Dies.",
        },
    ]);
});

it("a phone that lost its pairing can't resume a listed chat", async () => {
    const before = await boot();
    const task = await addTask(before);
    const sessionId = await before.create({ taskId: task.id }, "Chat");
    await before.lifecycle.prepareForShutdown();
    await before.saveList([{ sessionId }]);

    const t = await boot(before.tempDir);
    const resume = (mobileSessionId: string) =>
        t.resumer.resumeNow(sessionId, undefined, undefined, {
            clientId: "phone",
            principal: "mobile",
            mobileSessionId,
        }) ?? Promise.reject(new Error("not listed"));
    await expectRejects(resume("unknown"), "Mobile session has been revoked");
    expect(await resume("mob-1")).toBe(sessionId);
});
