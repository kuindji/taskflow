import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { SessionRef, Task } from "@taskflow/shared";
import { access, readFile, readdir, rm, writeFile } from "fs/promises";
import { join } from "path";
import { createBranchService } from "../../src/services/branch-service";
import { config } from "../../src/config";
import { ApiRouter } from "../../src/api/router";
import { registerProjectRoutes } from "../../src/api/routes/project-routes";
import { registerTaskRoutes } from "../../src/api/routes/task-routes";
import { registerProjectHandlers } from "../../src/handlers/project";
import { registerTaskHandlers } from "../../src/handlers/task";
import type { FlowRunner } from "../../src/services/flow-runner";
import type { FlowStore } from "../../src/services/flow-store";
import type { GitService } from "../../src/services/git-service";
import { createMediaStore } from "../../src/services/media/media-store";
import type { PtyManager } from "../../src/services/pty-manager";
import { deferred } from "../deferred";
import { expectRejects } from "../expect-rejects";
import { createSdkSessionHarness } from "../fake-sdk";
import { until } from "../until";

const TURN = '{"seq":1,"event":{"type":"turn.started","turnId":"1"}}\n';
const AT = "2026-12-20T10:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

const exists = (path: string) =>
    access(path).then(
        () => true,
        () => false,
    );

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

describe("closing a chat into history", () => {
    let harness: Harness;
    let projectId: string;
    let taskId: string;

    const historyDir = (id: string) => join(harness.tempDir, "closed-chats", config.instanceId, id);
    const logPath = (ownerId: string, id: string, kind = "sdk.jsonl") =>
        join(harness.tempDir, "session-logs", `${ownerId}--${id}.${kind}`);
    const sessionsOf = async (id = taskId) =>
        ((await harness.store.getTask(id))?.sessions ?? []).map((session) => session.id);
    const refOf = async (id: string) =>
        (await harness.store.getTask(taskId))?.sessions.find((session) => session.id === id);
    const settle = () => harness.lifecycle.drainSessionOutput();

    /** A running SDK chat that has had a turn. */
    async function startSdkChat(owner: { taskId?: string; projectId?: string } = { taskId }) {
        const { sessionId } = await harness.lifecycle.createSessionWithMeta({
            owner,
            type: "claude",
            mode: "sdk",
            label: "Named chat",
        });
        const { callbacks } = harness.driver.last();
        callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: AT });
        await settle();
        return sessionId;
    }

    const startCliChat = (extra: { prompt?: string; flow?: SessionRef["flow"] } = {}) =>
        harness.lifecycle.createSession({
            owner: { taskId },
            type: "claude",
            mode: "cli",
            ...extra,
        });

    /** An interrupted SDK chat with a transcript, written by hand. */
    async function addRef(owner: Task, overrides: Partial<SessionRef> = {}): Promise<SessionRef> {
        const ref: SessionRef = {
            id: "s1",
            type: "claude",
            mode: "sdk",
            label: "Chat",
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: config.instanceId,
            state: "interrupted",
            nativeSessionId: "native-1",
            cwd: harness.projectPath,
            ...overrides,
        };
        await writeFile(logPath(owner.id, ref.id), TURN);
        await harness.store.updateTask(owner.id, (task) => ({ sessions: [...task.sessions, ref] }));
        return ref;
    }

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-history-close-", { history: true });
        const project = await harness.store.addProject({ name: "P", path: harness.projectPath });
        projectId = project.id;
        taskId = (await harness.store.createTask({ projectId, title: "T", description: "" })).id;
    });
    afterEach(async () => {
        harness.ptyManager.releaseExits();
        await harness.sdkManager.stopAllSessions();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    describe("SDK chats", () => {
        it("keeps everything needed to resume, and moves the transcript", async () => {
            const { lifecycle, closedChats, broadcasts } = harness;
            const id = await startSdkChat();
            const ref = await refOf(id);
            broadcasts.length = 0;
            expect(lifecycle.getClosedChatOwner(id)).toBeNull();

            await lifecycle.closeClientSession(id);

            const entry = closedChats.get(id);
            expect(entry?.owner).toEqual({ taskId });
            expect(lifecycle.getClosedChatOwner(id)).toEqual({ taskId });
            expect(entry?.ref).toMatchObject({
                label: "Named chat",
                nativeSessionId: id,
                agentOptions: ref?.agentOptions,
                agentHomeDir: ref?.agentHomeDir,
                cwd: harness.projectPath,
            });
            expect(await sessionsOf()).toEqual([]);
            expect(await exists(logPath(taskId, id))).toBe(false);
            const transcript = await readFile(
                join(historyDir(id), "transcript.sdk.jsonl"),
                "utf-8",
            );
            expect(transcript).toContain('"turn.started"');

            const types = broadcasts.map((event) => event.type);
            const updated = types.lastIndexOf(MSG.TASK_UPDATED);
            const changed = types.indexOf(MSG.CLOSED_CHATS_CHANGED);
            expect((broadcasts[updated].payload as Task).sessions).toEqual([]);
            expect(updated).toBeLessThan(changed);
            expect(broadcasts[changed]?.payload).toEqual({ taskId, closedSessionId: id });
        });

        it("keeps the media", async () => {
            const media = createMediaStore(harness.tempDir, config.instanceId);
            await media.init();
            const withMedia = await createSdkSessionHarness("", {
                tempDir: harness.tempDir,
                history: true,
                mediaStore: media,
            });
            const removed: string[] = [];
            const remove = media.remove.bind(media);
            media.remove = async (id) => {
                removed.push(id);
                await remove(id);
            };
            const task = await withMedia.store.getTask(taskId);
            if (!task) throw new Error("no task");
            await addRef(task);
            await withMedia.lifecycle.closeClientSession("s1");
            expect(withMedia.closedChats.get("s1")).toBeDefined();
            expect(removed).toEqual([]);

            await withMedia.lifecycle.withTaskCascadeRemoval(
                taskId,
                () => withMedia.store.deleteTask(taskId),
                { chats: "delete" },
            );
            expect(removed).toEqual(["s1"]);
        });

        it("deletes a chat without a turn", async () => {
            const { lifecycle, closedChats } = harness;
            const { sessionId } = await lifecycle.createSessionWithMeta({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
            });
            await lifecycle.closeClientSession(sessionId);
            expect(closedChats.all()).toEqual([]);
            expect(await sessionsOf()).toEqual([]);
            expect(await exists(historyDir(sessionId))).toBe(false);
        });

        it("has the last event when the driver exits while the stop is still writing", async () => {
            const { lifecycle, closedChats, driver } = harness;
            const id = await startSdkChat();
            const { handle, callbacks } = driver.last();
            handle.close = async () => {
                callbacks.onExit(0);
                await Bun.sleep(20);
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId: "t1",
                    status: "interrupted",
                    finishedAt: AT,
                });
            };
            await lifecycle.closeClientSession(id);
            await settle();
            expect(closedChats.all()).toHaveLength(1);
            expect(await readFile(join(historyDir(id), "transcript.sdk.jsonl"), "utf-8")).toContain(
                '"turn.completed"',
            );
        });

        it("keeps the chat open when the stop fails, and closes it the next time", async () => {
            const { lifecycle, closedChats, driver } = harness;
            const id = await startSdkChat();
            const { handle, callbacks } = driver.last();
            const close = handle.close.bind(handle);
            handle.close = () => {
                callbacks.onExit(1);
                return Promise.reject(new Error("still running"));
            };
            await expectRejects(lifecycle.closeClientSession(id), "still running");
            await settle();
            expect(await sessionsOf()).toEqual([id]);
            expect(closedChats.all()).toEqual([]);

            handle.close = close;
            await lifecycle.closeClientSession(id);
            expect(await sessionsOf()).toEqual([]);
            expect(closedChats.get(id)).toBeDefined();
        });

        it("tries a stop that fails again before it gives up", async () => {
            const { lifecycle, closedChats, driver } = harness;
            const id = await startSdkChat();
            const { handle } = driver.last();
            const close = handle.close.bind(handle);
            let attempts = 0;
            handle.close = () => {
                attempts += 1;
                return attempts < 3 ? Promise.reject(new Error("still running")) : close();
            };
            await lifecycle.closeClientSession(id);
            expect(attempts).toBe(3);
            expect(await sessionsOf()).toEqual([]);
            expect(closedChats.get(id)).toBeDefined();
        });

        it("goes into history when the driver exits by itself", async () => {
            const id = await startSdkChat();
            harness.driver.last().callbacks.onExit(1);
            await settle();
            expect(harness.closedChats.get(id)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("keeps an interrupted chat, and the first closing time of a read-only one", async () => {
            const { lifecycle, closedChats, store } = harness;
            const task = await store.getTask(taskId);
            if (!task) throw new Error("no task");
            await addRef(task, {
                closedAt: "2026-12-05T10:00:00.000Z",
                restoreError: "The agent no longer has this conversation.",
            });
            await lifecycle.closeClientSession("s1");
            const entry = closedChats.get("s1");
            expect(entry).toMatchObject({
                closedAt: "2026-12-05T10:00:00.000Z",
                restoreError: "The agent no longer has this conversation.",
            });
            expect(entry?.ref.closedAt).toBeUndefined();
            expect(entry?.ref.restoreError).toBeUndefined();
        });

        it("stays open as interrupted when it can't be stored", async () => {
            const { lifecycle, closedChats } = harness;
            const id = await startSdkChat();
            const put = closedChats.put.bind(closedChats);
            closedChats.put = () => Promise.reject(new Error("disk full"));
            await expectRejects(lifecycle.closeClientSession(id), "disk full");
            expect((await refOf(id))?.state).toBe("interrupted");
            expect(await exists(logPath(taskId, id))).toBe(true);

            closedChats.put = put;
            await lifecycle.closeClientSession(id);
            expect(closedChats.get(id)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("stays open as interrupted when its transcript can't be read", async () => {
            const { lifecycle, closedChats, store } = harness;
            const id = await startSdkChat();
            const read = store.readSdkSessionEvents.bind(store);
            store.readSdkSessionEvents = () => Promise.reject(new Error("EIO"));
            await expectRejects(lifecycle.closeClientSession(id), "EIO");
            expect((await refOf(id))?.state).toBe("interrupted");

            store.readSdkSessionEvents = read;
            await lifecycle.closeClientSession(id);
            expect(closedChats.get(id)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("goes into history when another instance archives the task while it is stored", async () => {
            const { lifecycle, closedChats, store } = harness;
            const id = await startSdkChat();
            const put = closedChats.put.bind(closedChats);
            closedChats.put = async (...args) => {
                await put(...args);
                await store.archiveTask(taskId);
            };
            await lifecycle.closeClientSession(id);
            expect(closedChats.get(id)?.owner).toEqual({ taskId });
            expect((await store.getArchived(taskId))?.sessions).toEqual([]);
        });

        it("loses nothing while another instance is writing the task", async () => {
            const { lifecycle, closedChats, tempDir } = harness;
            const id = await startSdkChat();
            const taskFile = join(tempDir, "tasks", `${taskId}.json`);
            const whole = await readFile(taskFile, "utf-8");
            await writeFile(taskFile, whole.slice(0, 40));
            await expectRejects(lifecycle.closeClientSession(id), "can't be read right now");
            await writeFile(taskFile, whole);
            expect(await readFile(logPath(taskId, id), "utf-8")).toContain("turn.started");

            await lifecycle.closeClientSession(id);
            expect(closedChats.get(id)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("looks again when the task could not be read a moment ago", async () => {
            const { lifecycle, closedChats, store } = harness;
            const id = await startSdkChat();
            const lists = { getTask: store.getTask, listTasks: store.listTasks };
            harness.driver.last().handle.close = async () => {
                store.getTask = () => Promise.resolve(null);
                store.listTasks = async () => {
                    Object.assign(store, lists);
                    return [];
                };
            };
            await lifecycle.closeClientSession(id);
            expect(closedChats.get(id)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("is only open when it was stored but the task can't be written", async () => {
            const { lifecycle, closedChats, store } = harness;
            const id = await startSdkChat();
            const update = store.updateTask.bind(store);
            let failures = 1;
            store.updateTask = (...args) =>
                failures-- > 0 ? Promise.reject(new Error("locked")) : update(...args);
            await expectRejects(lifecycle.closeClientSession(id), "locked");
            expect((await refOf(id))?.state).toBe("interrupted");
            expect(closedChats.all()).toEqual([]);
            expect(await readFile(logPath(taskId, id), "utf-8")).toContain("turn.started");
        });

        it("is in history when the task was written and only the answer was an error", async () => {
            const { lifecycle, closedChats, store } = harness;
            const id = await startSdkChat();
            const update = store.updateTask.bind(store);
            store.updateTask = async (...args) => {
                store.updateTask = update;
                await update(...args);
                throw new Error("lock not released");
            };
            await lifecycle.closeClientSession(id);
            expect(await sessionsOf()).toEqual([]);
            expect(closedChats.get(id)).toBeDefined();
        });
    });

    describe("terminal chats", () => {
        it("deletes one in which nothing was sent, typed text included", async () => {
            const id = await startCliChat();
            expect((await refOf(id))?.messaged).toBe(false);
            harness.ptyManager.write(id, "hello");
            await harness.lifecycle.closeClientSession(id);
            await settle();
            expect(harness.closedChats.all()).toEqual([]);
            expect(await sessionsOf()).toEqual([]);
        });

        for (const [name, enter] of [
            ["Enter", "\r"],
            ["Enter of the kitty protocol", "\x1b[13u"],
            ["text the HTTP route sends", "hi\r"],
        ] as const) {
            it(`keeps one after ${name}, even when it is closed at once`, async () => {
                const id = await startCliChat();
                harness.ptyManager.write(id, enter);
                await harness.lifecycle.closeClientSession(id);
                expect(harness.closedChats.get(id)?.ref.messaged).toBe(true);
            });
        }

        it("records that something was sent", async () => {
            const id = await startCliChat();
            harness.ptyManager.write(id, "hi\r");
            await settle();
            expect((await refOf(id))?.messaged).toBe(true);
        });

        it("keeps one that was launched with a prompt, without its output log", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            const id = await startCliChat({ prompt: "Fix it" });
            ptyManager.spawns[0]?.onData("output", 1);
            await settle();
            expect(await exists(logPath(taskId, id, "jsonl"))).toBe(true);
            ptyManager.holdExits = true;
            await lifecycle.closeClientSession(id);
            // The last output of a process that is being stopped.
            ptyManager.spawns[0]?.onData("bye", 2);
            ptyManager.releaseExits();
            await settle();
            expect(closedChats.get(id)?.ref.nativeSessionId).toBe(id);
            expect(await exists(logPath(taskId, id, "jsonl"))).toBe(false);
        });

        it("keeps one from before the field existed", async () => {
            const { store, lifecycle, closedChats } = harness;
            const task = await store.getTask(taskId);
            if (!task) throw new Error("no task");
            await addRef(task, { mode: "cli" });
            await lifecycle.closeClientSession("s1");
            expect(closedChats.get("s1")).toBeDefined();
        });

        it("keeps one whose agent exits by itself, and one closed with /done", async () => {
            const { ptyManager, closedChats } = harness;
            const exited = await startCliChat({ prompt: "a" });
            const done = await startCliChat({ prompt: "b" });
            ptyManager.exit(exited, 0);
            ptyManager.close(done);
            await settle();
            expect(closedChats.get(exited)).toBeDefined();
            expect(closedChats.get(done)).toBeDefined();
            expect(await sessionsOf()).toEqual([]);
        });

        it("drops the flow of a flow step", async () => {
            const id = await startCliChat({
                prompt: "step",
                flow: { flowId: "f", actionEntryId: "a" },
            });
            expect((await refOf(id))?.flow).toBeDefined();
            await harness.lifecycle.closeClientSession(id);
            expect(harness.closedChats.get(id)?.ref).toBeDefined();
            expect(harness.closedChats.get(id)?.ref.flow).toBeUndefined();
        });

        it("ignores the late exit of a process that was replaced", async () => {
            const { lifecycle, ptyManager, tray, broadcasts, closedChats, store } = harness;
            const exits: number[] = [];
            const id = await lifecycle.createSession({
                owner: { taskId },
                type: "claude",
                mode: "cli",
                prompt: "hello",
                onSessionExited: (_id, code) => exits.push(code),
            });
            ptyManager.holdExits = true;
            await lifecycle.closeClientSession(id);
            const entry = closedChats.get(id);
            if (!entry) throw new Error("no entry");
            await closedChats.forget(id);
            await store.updateTask(taskId, { sessions: [{ ...entry.ref, state: "interrupted" }] });
            // A resume waits for the old process. This is what holds if one gets past that.
            ptyManager.isExiting = () => false;
            await lifecycle.resumeSession(id);
            tray.setSessionStatus(id, "working");
            broadcasts.length = 0;

            ptyManager.spawns[0]?.onData("late output", 9);
            ptyManager.releaseExits();
            await settle();

            expect(exits).toEqual([129]);
            expect((await refOf(id))?.state).toBe("live");
            expect(ptyManager.has(id)).toBe(true);
            expect(tray.getSessionStatus(id)).toBe("working");
            expect(broadcasts).toEqual([]);
            expect(closedChats.all()).toEqual([]);
        });

        it("resumes only once the old process of a chat that could not be stored is gone", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            const id = await startCliChat({ prompt: "hello" });
            ptyManager.holdExits = true;
            const put = closedChats.put.bind(closedChats);
            closedChats.put = () => Promise.reject(new Error("disk full"));
            await expectRejects(lifecycle.closeClientSession(id), "disk full");
            const resumed = lifecycle.resumeSession(id);
            await Bun.sleep(30);
            expect(ptyManager.spawns).toHaveLength(1);
            ptyManager.releaseExits();
            await resumed;
            await settle();
            expect((await refOf(id))?.state).toBe("live");
            closedChats.put = put;
        });

        it("kills the process also when the chat can't be stored", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            const id = await startCliChat({ prompt: "hello" });
            closedChats.put = () => Promise.reject(new Error("disk full"));
            await expectRejects(lifecycle.closeClientSession(id), "disk full");
            await settle();
            expect(ptyManager.has(id)).toBe(false);
            expect((await refOf(id))?.state).toBe("interrupted");
        });
    });

    it("keeps no shell, remote agent session or master chat", async () => {
        const { lifecycle, ptyManager, closedChats, store } = harness;
        const shell = await lifecycle.createSession({
            owner: { taskId },
            type: "shell",
            shell: "/bin/sh",
        });
        const remote = await lifecycle.createSession({
            owner: { projectId },
            type: "claude",
            prompt: "x",
            remoteControl: true,
        });
        const master = await lifecycle.createSession({
            owner: { master: true },
            type: "claude",
            prompt: "x",
            cwd: harness.projectPath,
        });
        ptyManager.write(shell, "ls\r");
        for (const id of [shell, remote, master]) await lifecycle.closeClientSession(id);
        await settle();
        expect(closedChats.all()).toEqual([]);
        expect(await sessionsOf()).toEqual([]);
        expect(store.getMasterSessions()).toEqual([]);
    });

    it("leaves a chat of another instance alone", async () => {
        const task = await harness.store.getTask(taskId);
        if (!task) throw new Error("no task");
        await addRef(task, { instance: "other" });
        await harness.lifecycle.closeClientSession("s1");
        expect(await sessionsOf()).toEqual(["s1"]);
        expect(harness.closedChats.all()).toEqual([]);
        expect(await exists(logPath(taskId, "s1"))).toBe(true);
    });

    describe("the unsent text", () => {
        let saveCount = 0;
        /** The answer's status. */
        async function saveDraft(sessionId: string): Promise<string> {
            saveCount += 1;
            const { status } = await harness.chatDrafts.save({
                sessionId,
                deviceId: "mac",
                saveId: `save-${saveCount}`,
                base: null,
                text: "Fix login",
                editedAgoMs: 0,
            });
            return status;
        }
        const draftIds = () =>
            harness.chatDrafts
                .list()
                .drafts.map(({ sessionId }) => sessionId)
                .sort();
        const currentTask = async () => {
            const task = await harness.store.getTask(taskId);
            if (!task) throw new Error("no task");
            return task;
        };

        it("goes with a chat that is closed, live or interrupted, with a turn or without", async () => {
            const live = await startSdkChat();
            const { sessionId: unused } = await harness.lifecycle.createSessionWithMeta({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
            });
            await addRef(await currentTask());
            for (const id of [live, unused, "s1"]) {
                expect(await saveDraft(id)).toBe("saved");
                await harness.lifecycle.closeClientSession(id);
                expect(draftIds()).toEqual([]);
                expect(await saveDraft(id)).toBe("gone");
            }
        });

        it("goes when the agent exits by itself", async () => {
            const id = await startSdkChat();
            await saveDraft(id);
            harness.driver.last().callbacks.onExit(1);
            await until(() => draftIds().length === 0);
        });

        it("goes when the chat was taken off the list before", async () => {
            const id = await startSdkChat();
            await saveDraft(id);
            await harness.store.updateTask(taskId, () => ({ sessions: [] }));
            await harness.lifecycle.closeClientSession(id);
            expect(draftIds()).toEqual([]);
        });

        it("doesn't hold up a close while a save is looking for the chat", async () => {
            await addRef(await currentTask());
            const { store, lifecycle } = harness;
            const looking = deferred();
            const listProjects = store.listProjects.bind(store);
            const reached = deferred();
            store.listProjects = async (unreadable) => {
                // Only the look-up of the save names a set.
                if (unreadable) {
                    reached.resolve();
                    await looking.promise;
                }
                return listProjects(unreadable);
            };
            const saving = saveDraft("s1");
            await reached.promise;
            const closing = lifecycle.closeClientSession("s1");
            await until(async () => (await sessionsOf()).length === 0);
            looking.resolve();
            await closing;
            await saving;
            expect(draftIds()).toEqual([]);
        });

        it("stays when the chat can't be closed", async () => {
            await addRef(await currentTask());
            await saveDraft("s1");
            harness.closedChats.put = () => Promise.reject(new Error("disk full"));
            await expectRejects(harness.lifecycle.closeClientSession("s1"), "disk full");
            expect(draftIds()).toEqual(["s1"]);
        });

        it("a failed clean-up doesn't fail the close", async () => {
            const id = await startSdkChat();
            harness.chatDrafts.forget = () => Promise.reject(new Error("disk full"));
            await harness.lifecycle.closeClientSession(id);
            expect(await sessionsOf()).toEqual([]);
        });

        it("stays over a shutdown", async () => {
            const id = await startSdkChat();
            await saveDraft(id);
            await harness.lifecycle.prepareForShutdown();
            expect(draftIds()).toEqual([id]);
        });

        it("goes with an archived or deleted owner, for running and interrupted chats", async () => {
            const { lifecycle, store } = harness;
            const removals = [
                () =>
                    lifecycle.withTaskCascadeRemoval(taskId, () => store.archiveTask(taskId), {
                        chats: "keep",
                    }),
                () =>
                    lifecycle.withTaskCascadeRemoval(taskId, () => store.deleteTask(taskId), {
                        chats: "delete",
                    }),
                () => lifecycle.withProjectRemoval(projectId, () => store.removeProject(projectId)),
            ];
            for (const remove of removals) {
                taskId = (await store.createTask({ projectId, title: "T", description: "" })).id;
                const live = await startSdkChat();
                await addRef(await currentTask());
                expect(await saveDraft(live)).toBe("saved");
                expect(await saveDraft("s1")).toBe("saved");
                await remove();
                expect(draftIds()).toEqual([]);
                await harness.closedChats.remove("s1");
            }
        });

        it("stays when its owner is still there after the deletion", async () => {
            await addRef(await currentTask());
            await saveDraft("s1");
            // As when another instance brings the task back meanwhile.
            await harness.lifecycle.withTaskCascadeRemoval(taskId, async () => {}, {
                chats: "delete",
            });
            expect(draftIds()).toEqual(["s1"]);
        });

        it("stays when deleting its owner fails", async () => {
            await addRef(await currentTask());
            await saveDraft("s1");
            await expectRejects(
                harness.lifecycle.withTaskCascadeRemoval(
                    taskId,
                    () => Promise.reject(new Error("disk full")),
                    { chats: "delete" },
                ),
                "disk full",
            );
            expect(draftIds()).toEqual(["s1"]);
        });
    });

    describe("archiving and deleting", () => {
        it("keeps a terminal chat when deleting its task fails", async () => {
            const { lifecycle, store, closedChats, driver } = harness;
            const terminal = await startCliChat({ prompt: "hello" });
            await startSdkChat();
            driver.last().handle.close = async () => {
                await Bun.sleep(20);
                throw new Error("still running");
            };
            await expectRejects(
                lifecycle.withTaskCascadeRemoval(taskId, () => store.deleteTask(taskId), {
                    chats: "delete",
                }),
                "still running",
            );
            await settle();
            expect(await store.getTask(taskId)).not.toBeNull();
            expect(closedChats.get(terminal)).toBeDefined();
            driver.last().handle.close = async () => {};
        });

        it("shows the chats it stopped as interrupted when deleting a task fails", async () => {
            const { lifecycle, store, driver } = harness;
            const stopped = await startSdkChat();
            const running = await startSdkChat();
            driver.last().handle.close = () => Promise.reject(new Error("still running"));
            const remove = (work: () => Promise<unknown>) =>
                lifecycle.withTaskCascadeRemoval(taskId, work, { chats: "delete" });
            await expectRejects(
                remove(() => store.deleteTask(taskId)),
                "still running",
            );
            expect((await refOf(stopped))?.state).toBe("interrupted");
            expect((await refOf(running))?.state).toBe("live");

            driver.last().handle.close = async () => {};
            await expectRejects(
                remove(() => Promise.reject(new Error("locked"))),
                "locked",
            );
            expect((await refOf(running))?.state).toBe("interrupted");
        });

        it("keeps the chats of a task that is unarchived while it is being deleted", async () => {
            const { lifecycle, store, closedChats } = harness;
            const id = await startSdkChat();
            await lifecycle.closeClientSession(id);
            await store.archiveTask(taskId);
            const remove = (work: () => Promise<void>) =>
                lifecycle.withTaskCascadeRemoval(taskId, work, { chats: "delete" });
            await expectRejects(
                remove(async () => {
                    // Another client, before this one gets to the record.
                    const task = await store.unarchiveTask(taskId);
                    await addRef(task);
                    await store.deleteArchived(taskId);
                }),
                "unarchived meanwhile",
            );
            expect(await sessionsOf()).toEqual(["s1"]);
            expect(await exists(logPath(taskId, "s1"))).toBe(true);
            expect(closedChats.get(id)).toBeDefined();

            // An unarchive that has not removed the archived copy yet.
            const taskFile = join(harness.tempDir, "tasks", `${taskId}.json`);
            const active = await readFile(taskFile, "utf-8");
            await store.archiveTask(taskId);
            await writeFile(taskFile, active);
            await expectRejects(
                remove(() => store.deleteArchived(taskId)),
                "unarchived meanwhile",
            );
            expect(await exists(logPath(taskId, "s1"))).toBe(true);

            // And when it comes back right after its record was deleted.
            await remove(async () => {});
            expect(closedChats.get(id)).toBeDefined();
        });

        it("doesn't archive a subtask it could not read when it stopped the agents", async () => {
            const { lifecycle, store } = harness;
            const subtask = await store.createTask({
                projectId,
                parentId: taskId,
                title: "Sub",
                description: "",
            });
            const id = await startSdkChat({ taskId: subtask.id });
            const listTasks = store.listTasks;
            const missInFirstScan = () => {
                let reads = 2;
                store.listTasks = () => {
                    if (--reads === 0) store.listTasks = listTasks;
                    return Promise.resolve([]);
                };
            };
            missInFirstScan();
            let archived = false;
            const archive = () =>
                lifecycle.withTaskCascadeRemoval(taskId, async () => void (archived = true), {
                    chats: "keep",
                });
            await expectRejects(archive(), "The tasks changed meanwhile");
            expect(archived).toBe(false);
            expect(harness.sdkManager.isLive(id)).toBe(true);
            await archive();
            expect(harness.closedChats.get(id)).toBeDefined();

            // Nor deletes one whose history it did not see.
            missInFirstScan();
            await expectRejects(
                lifecycle.withTaskCascadeRemoval(taskId, () => store.deleteTask(taskId), {
                    chats: "delete",
                }),
                "The tasks changed meanwhile",
            );
            expect(harness.closedChats.get(id)).toBeDefined();
        });

        it("marks a task that is unarchived while the tasks are listed", async () => {
            const { lifecycle, store, closedChats } = harness;
            await store.archiveTask(taskId);
            const listArchived = store.listArchived.bind(store);
            store.listArchived = async (...args) => {
                store.listArchived = listArchived;
                await store.unarchiveTask(taskId);
                return listArchived(...args);
            };
            await lifecycle.withProjectRemoval(projectId, () => store.removeProject(projectId));
            expect(await closedChats.deletedOwners(Date.now())).toContain(taskId);
        });

        it("marks a task that was created while the agents were being stopped", async () => {
            const { lifecycle, store, closedChats, driver } = harness;
            await startSdkChat();
            let created = "";
            driver.last().handle.close = async () => {
                created = (await store.createTask({ projectId, title: "New", description: "" })).id;
            };
            await lifecycle.withProjectRemoval(projectId, () => store.removeProject(projectId));
            expect(await store.getTask(created)).toBeNull();
            expect(await closedChats.deletedOwners(Date.now())).toContain(created);
        });

        it("removes a project's task that is unarchived while the tasks are listed", async () => {
            const { store } = harness;
            await store.archiveTask(taskId);
            const listArchived = store.listArchived.bind(store);
            store.listArchived = async (...args) => {
                store.listArchived = listArchived;
                await store.unarchiveTask(taskId);
                return listArchived(...args);
            };
            await store.removeProject(projectId);
            expect(await store.getTask(taskId)).toBeNull();
        });

        it("waits for a subtask file that is being written", async () => {
            const { lifecycle, store, tempDir, closedChats } = harness;
            const subtask = await store.createTask({
                projectId,
                parentId: taskId,
                title: "Sub",
                description: "",
            });
            const id = await startSdkChat({ taskId: subtask.id });
            const file = join(tempDir, "tasks", `${subtask.id}.json`);
            const whole = await readFile(file, "utf-8");
            await writeFile(file, whole.slice(0, 40));
            const archived = lifecycle.withTaskCascadeRemoval(
                taskId,
                () => store.archiveTask(taskId),
                { chats: "keep" },
            );
            await Bun.sleep(30);
            await writeFile(file, whole);
            await archived;
            expect(closedChats.get(id)).toBeDefined();
        });

        it("doesn't archive a task it could not read a moment ago", async () => {
            const { lifecycle, store, closedChats } = harness;
            const id = await startSdkChat();
            const archive = () =>
                lifecycle.withTaskCascadeRemoval(taskId, () => store.archiveTask(taskId), {
                    chats: "keep",
                });
            const getTask = store.getTask;
            harness.driver.last().handle.close = async () => {
                store.getTask = () => {
                    store.getTask = getTask;
                    return Promise.resolve(null);
                };
            };
            await expectRejects(archive(), "can't be read right now");
            expect(await sessionsOf()).toEqual([id]);

            // Unreadable for every look, and fine right after.
            let failures = 3;
            store.getTask = (...args) => {
                if (--failures === 0) store.getTask = getTask;
                return failures >= 0 ? Promise.resolve(null) : getTask.apply(store, args);
            };
            await expectRejects(archive(), "can't be read right now");
            await archive();
            expect(closedChats.get(id)).toBeDefined();
            expect((await store.getArchived(taskId))?.sessions).toEqual([]);
        });

        it("keeps nothing of a chat whose process exits after its task was deleted", async () => {
            const { store, closedChats, ptyManager } = harness;
            const id = await startCliChat({ prompt: "hello" });
            const put = closedChats.put.bind(closedChats);
            closedChats.put = async (entry) => {
                await put(entry);
                await store.deleteTask(taskId);
            };
            ptyManager.exit(id, 0);
            await settle();
            expect(closedChats.all()).toEqual([]);
            expect(await exists(historyDir(id))).toBe(false);
        });

        /** Sends the same request over the WebSocket or over HTTP. */
        function requests(via: "WebSocket" | "HTTP") {
            const { store, lifecycle, router, ptyManager, broadcasts } = harness;
            const services = {
                browserTabService: { closeForOwner: async () => {} },
                gitService: {} as GitService,
                branches: createBranchService({ taskStore: store }),
            };
            const broadcast = (event: (typeof broadcasts)[number]) => broadcasts.push(event);
            if (via === "WebSocket") {
                registerTaskHandlers({
                    ...services,
                    router,
                    store,
                    broadcast,
                    closeSession: (id) => ptyManager.close(id),
                    withTaskCascadeRemoval: lifecycle.withTaskCascadeRemoval,
                });
                registerProjectHandlers(
                    router,
                    store,
                    services.gitService,
                    services.browserTabService,
                    (id) => ptyManager.close(id),
                    undefined,
                    broadcast,
                    lifecycle.withProjectRemoval,
                );
                return {
                    archive: () => router.handle(MSG.TASK_ARCHIVE, { id: taskId }),
                    unarchive: () => router.handle(MSG.TASK_UNARCHIVE, { id: taskId }),
                    remove: () => router.handle(MSG.TASK_DELETE, { id: taskId }),
                    removeProject: () => router.handle(MSG.PROJECT_REMOVE, { id: projectId }),
                };
            }
            const apiRouter = new ApiRouter();
            const routeDeps = {
                ...services,
                apiRouter,
                taskStore: store,
                ptyManager: ptyManager as unknown as PtyManager,
                broadcast,
                flowStore: {
                    getFlowRunsForOwner: async () => [],
                    getAllActiveRuns: async () => [],
                } as unknown as FlowStore,
                flowRunner: {} as FlowRunner,
                withTaskCascadeRemoval: lifecycle.withTaskCascadeRemoval,
                withProjectRemoval: lifecycle.withProjectRemoval,
            };
            registerTaskRoutes(routeDeps);
            registerProjectRoutes(routeDeps);
            const send = async (method: string, path: string) => {
                const response = await apiRouter.handle(
                    new Request(`http://localhost${path}`, { method }),
                );
                if (!response?.ok) throw new Error(await response?.text());
            };
            return {
                archive: () => send("POST", `/api/tasks/${taskId}/archive`),
                unarchive: () => send("POST", `/api/tasks/${taskId}/unarchive`),
                remove: () => send("DELETE", `/api/tasks/${taskId}`),
                removeProject: () => send("DELETE", `/api/projects/${projectId}`),
            };
        }

        /** One open chat on the task and one on a subtask. */
        async function openChats(): Promise<string> {
            const { store } = harness;
            const task = await store.getTask(taskId);
            if (!task) throw new Error("no task");
            const subtask = await store.createTask({
                projectId,
                parentId: taskId,
                title: "Sub",
                description: "",
            });
            await addRef(task);
            await addRef(subtask, { id: "s2" });
            return subtask.id;
        }

        for (const via of ["WebSocket", "HTTP"] as const) {
            it(`${via}: archiving keeps the chats of the task and its subtasks`, async () => {
                const { closedChats, store } = harness;
                const subtaskId = await openChats();
                const task = await store.getTask(taskId);
                if (!task) throw new Error("no task");
                await addRef(task, { id: "theirs", instance: "other" });
                const live = await startSdkChat();
                const { archive, unarchive } = requests(via);

                await archive();
                expect(
                    closedChats
                        .list({ taskId })
                        .map((entry) => entry.ref.id)
                        .sort(),
                ).toEqual([live, "s1"].sort());
                expect(closedChats.list({ taskId: subtaskId }).map((e) => e.ref.id)).toEqual([
                    "s2",
                ]);
                expect(
                    (await store.getArchived(taskId))?.sessions.map((session) => session.id),
                ).toEqual(["theirs"]);

                await unarchive();
                expect(closedChats.list({ taskId })).toHaveLength(2);
                expect(closedChats.list({ taskId: subtaskId })).toHaveLength(1);
            });

            it(`${via}: deleting a task deletes its history`, async () => {
                const { closedChats, lifecycle } = harness;
                await openChats();
                await lifecycle.closeClientSession("s1");
                await lifecycle.closeClientSession("s2");
                const { remove } = requests(via);
                await remove();
                expect(closedChats.all()).toEqual([]);
                expect(
                    await readdir(join(harness.tempDir, "closed-chats", config.instanceId)),
                ).toEqual([]);
                expect(await readdir(join(harness.tempDir, "session-logs"))).toEqual([]);
            });

            it(`${via}: deleting a project deletes the history of its archived tasks`, async () => {
                const { closedChats, broadcasts } = harness;
                await openChats();
                const chat = await startSdkChat({ projectId });
                await harness.lifecycle.closeClientSession(chat);
                const { archive, removeProject } = requests(via);
                await archive();
                expect(closedChats.all()).toHaveLength(3);
                broadcasts.length = 0;
                await removeProject();
                expect(closedChats.all()).toEqual([]);
                expect(broadcasts.map((event) => event.type)).toContain(MSG.CLOSED_CHATS_CHANGED);
            });
        }

        it("leaves the task active when a chat can't be stored", async () => {
            const { closedChats, lifecycle, store } = harness;
            await openChats();
            const live = await startSdkChat();
            closedChats.put = () => Promise.reject(new Error("disk full"));
            await expectRejects(
                lifecycle.withTaskCascadeRemoval(taskId, () => store.archiveTask(taskId), {
                    chats: "keep",
                }),
                "disk full",
            );
            expect((await store.getTask(taskId))?.status).toBe("active");
            // Its process is gone, so it must not look alive.
            expect((await refOf(live))?.state).toBe("interrupted");
            expect((await refOf("s1"))?.state).toBe("interrupted");
        });

        it("finishes together with a move that is waiting for the task", async () => {
            const { lifecycle, store, closedChats } = harness;
            const other = await store.createTask({ projectId, title: "Other", description: "" });
            const id = await startSdkChat();
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            const blocker = store.withOwnerLocks([`task:${other.id}`], () => gate);
            const moved = lifecycle.moveSession(id, { taskId: other.id }).then(
                () => "moved",
                (error: unknown) => String(error),
            );
            await Bun.sleep(10);
            const archived = lifecycle.withTaskCascadeRemoval(
                taskId,
                () => store.archiveTask(taskId),
                { chats: "keep" },
            );
            await Bun.sleep(10);
            release();
            await blocker;
            const result = await moved;
            await archived;
            expect(["moved", "Error: Owner is being removed"]).toContain(result);
            const open = (await store.getTask(other.id))?.sessions.length ?? 0;
            expect(open + closedChats.all().length).toBe(1);
        });
    });

    describe("purging", () => {
        const closeByHand = async (closedAt?: string) => {
            const task = await harness.store.getTask(taskId);
            if (!task) throw new Error("no task");
            await addRef(task, closedAt ? { closedAt } : {});
            await harness.lifecycle.closeClientSession("s1");
        };
        const longAgo = () => new Date(Date.now() - 31 * DAY_MS).toISOString();

        it("removes chats closed more than 30 days ago and says whose they were", async () => {
            const { lifecycle, closedChats, broadcasts } = harness;
            await closeByHand(longAgo());
            broadcasts.length = 0;
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toEqual([]);
            expect(broadcasts).toEqual([{ type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId } }]);
        });

        it("leaves the media of a chat that is open alone", async () => {
            const { lifecycle, closedChats, store } = harness;
            await closeByHand(longAgo());
            const entry = closedChats.get("s1");
            if (!entry) throw new Error("no entry");
            await store.updateTask(taskId, { sessions: [entry.ref] });
            const remove = closedChats.remove.bind(closedChats);
            const removed: string[] = [];
            closedChats.remove = (id) => {
                removed.push(id);
                return remove(id);
            };
            await lifecycle.purgeClosedChats();
            expect(removed).toEqual([]);
        });

        it("finishes a deletion that crashed after the record was gone", async () => {
            const { lifecycle, closedChats, store } = harness;
            await closeByHand();
            await closedChats.markOwnersDeleted([taskId]);
            await store.deleteTask(taskId);
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toEqual([]);
            expect(await exists(historyDir("s1"))).toBe(false);
        });

        it("keeps the history of a task whose deletion failed or whose file is torn", async () => {
            const { lifecycle, closedChats, store, tempDir } = harness;
            await closeByHand();
            await closedChats.markOwnersDeleted([taskId]);
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toHaveLength(1);

            const taskFile = join(tempDir, "tasks", `${taskId}.json`);
            const whole = await readFile(taskFile, "utf-8");
            await writeFile(taskFile, whole.slice(0, 40));
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toHaveLength(1);

            await writeFile(taskFile, whole);
            await store.archiveTask(taskId);
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toHaveLength(1);
        });

        it("keeps a project's history until its deletion shows in projects.json", async () => {
            const { lifecycle, closedChats, store, tempDir } = harness;
            const chat = await startSdkChat({ projectId });
            await lifecycle.closeClientSession(chat);
            await closedChats.markOwnersDeleted([projectId]);
            const file = join(tempDir, "projects.json");
            const whole = await readFile(file, "utf-8");
            for (const content of [whole, whole.slice(0, 20), ""]) {
                await writeFile(file, content);
                await lifecycle.purgeClosedChats();
                expect(closedChats.all()).toHaveLength(1);
            }
            await rm(file);
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toHaveLength(1);

            await writeFile(file, whole);
            await store.removeProject(projectId);
            await lifecycle.purgeClosedChats();
            expect(closedChats.all()).toEqual([]);
        });

        it("removes what a second instance has of a deleted task", async () => {
            const theirs = await createSdkSessionHarness("", {
                tempDir: harness.tempDir,
                history: true,
                historyInstanceId: "other",
            });
            await theirs.closedChats.put({
                version: 1,
                ref: { id: "o1", type: "claude", label: "Theirs", createdAt: "2026-12-01" },
                owner: { taskId },
                closedAt: new Date().toISOString(),
            });
            const { lifecycle, store } = harness;
            await lifecycle.withTaskCascadeRemoval(taskId, () => store.deleteTask(taskId), {
                chats: "delete",
            });
            expect(theirs.closedChats.all()).toHaveLength(1);
            await theirs.lifecycle.purgeClosedChats();
            expect(theirs.closedChats.all()).toEqual([]);
        });
    });
});
