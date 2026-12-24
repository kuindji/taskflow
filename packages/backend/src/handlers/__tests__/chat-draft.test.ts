import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    MSG,
    type ChatDraft,
    type ChatDraftListResponse,
    type ChatDraftSaveResponse,
    type SdkQueuedPrompt,
    type SessionCreateResponse,
    type SessionRef,
} from "@taskflow/shared";
import { rm, writeFile } from "fs/promises";
import { join } from "path";
import { deferred } from "../../../tests/deferred";
import { expectRejects } from "../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";
import { until } from "../../../tests/until";
import { config } from "../../config";

const MESSAGE_ID = "message-1";

describe("unsent texts", () => {
    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let projectId: string;
    let taskId: string;
    let sessionId: string;
    let saveCount: number;

    beforeEach(async () => {
        saveCount = 0;
        harness = await createSdkSessionHarness("taskflow-chat-draft-", { history: true });
        const { store, projectPath } = harness;
        projectId = (await store.addProject({ name: "P", path: projectPath })).id;
        taskId = (await store.createTask({ projectId, title: "T", description: "" })).id;
        sessionId = await createChat();
    });

    async function createChat(): Promise<string> {
        const payload = { taskId, type: "claude", mode: "sdk" };
        const created = await harness.router.handle(MSG.SESSION_CREATE, payload);
        return (created as SessionCreateResponse).sessionId;
    }

    afterEach(async () => {
        await harness.sdkManager.stopAllSessions();
        await harness.chatDrafts.stop();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const savePayload = (text: string, over: Record<string, unknown> = {}) => {
        saveCount += 1;
        return {
            sessionId,
            deviceId: "mac",
            saveId: `save-${saveCount}`,
            base: null,
            text,
            editedAgoMs: 0,
            ...over,
        };
    };
    const send = (over: Record<string, unknown> = {}) =>
        harness.router.handle(MSG.CHAT_DRAFT_SAVE, savePayload("Fix login", over));
    async function save(text: string): Promise<ChatDraft> {
        const answer = (await send({ text })) as ChatDraftSaveResponse;
        if (answer.status !== "saved") throw new Error(answer.status);
        return answer.draft;
    }
    const list = async () =>
        (await harness.router.handle(MSG.CHAT_DRAFT_LIST, {})) as ChatDraftListResponse;
    const textNow = async () => (await list()).drafts.map(({ text }) => text);
    const sourceOf = ({ draftId, revision }: ChatDraft) => ({
        deviceId: "mac",
        base: { draftId, revision },
        saveId: null,
    });
    const prompt = (text: string, over: Record<string, unknown> = {}) =>
        harness.router.handle(MSG.SDK_SESSION_PROMPT, {
            sessionId,
            text,
            mode: "queue",
            clientMessageId: MESSAGE_ID,
            ...over,
        });
    const addInterrupted = (id: string, over: Partial<SessionRef> = {}) =>
        harness.store.updateProject(projectId, (project) => ({
            sessions: [
                ...project.sessions,
                {
                    id,
                    type: "claude",
                    mode: "sdk",
                    label: id,
                    createdAt: "2026-12-24T10:00:00.000Z",
                    instance: config.instanceId,
                    state: "interrupted",
                    ...over,
                },
            ],
        }));

    describe("requests", () => {
        test("a saved text is listed and announced", async () => {
            const draft = await save("Fix login");
            expect(await list()).toEqual({ drafts: [draft], unreadable: [] });
            expect(harness.broadcasts.at(-1)).toEqual({
                type: MSG.CHAT_DRAFT_CHANGED,
                payload: draft,
            });
            const { draftId } = draft;
            await harness.router.handle(MSG.CHAT_DRAFT_LEAVE, {
                sessionId,
                deviceId: "mac",
                draftId,
            });
            expect((await list()).drafts).toEqual([{ ...draft, listed: true }]);
        });

        test("are refused when a field is wrong", async () => {
            const wrong: Record<string, unknown>[] = [
                { sessionId: "../x" },
                { sessionId: 1 },
                { deviceId: "" },
                { deviceId: "a b" },
                { saveId: undefined },
                { base: undefined },
                { base: { draftId: "d" } },
                { base: { draftId: "d", revision: 1.5 } },
                { text: undefined },
                { text: "x".repeat(100_001) },
                { tooLong: false },
                { tooLong: true, text: "x" },
                { editedAgoMs: "1" },
                { editedAgoMs: Number.NaN },
                { left: false },
            ];
            for (const over of wrong) await expectRejects(send(over), /Field "/);
            for (const payload of [null, "x", []]) {
                await expectRejects(harness.router.handle(MSG.CHAT_DRAFT_SAVE, payload), "Invalid");
            }
            await expectRejects(
                harness.router.handle(MSG.CHAT_DRAFT_LEAVE, { sessionId, deviceId: "mac" }),
                /Field "draftId"/,
            );
            await expectRejects(prompt("hello", { draft: { deviceId: "mac" } }), /Field "/);
            expect((await list()).drafts).toEqual([]);
            expect(harness.driver.last().handle.prompts).toEqual([]);
            expect(await send({ text: "x".repeat(100_000) })).toMatchObject({ status: "saved" });
        });
    });

    describe("which chats have one", () => {
        const statusOf = async (id: string) =>
            ((await send({ sessionId: id })) as ChatDraftSaveResponse).status;

        test("live and interrupted SDK chats, wherever they are", async () => {
            await addInterrupted("in-project");
            await harness.store.addMasterSession({
                id: "in-master",
                type: "claude",
                mode: "sdk",
                label: "M",
                createdAt: "2026-12-24T10:00:00.000Z",
                instance: config.instanceId,
                state: "interrupted",
            });
            for (const id of [sessionId, "in-project", "in-master"]) {
                expect(await statusOf(id)).toBe("saved");
            }
        });

        test("no terminals, background chats, other instances' chats or unknown ones", async () => {
            await addInterrupted("terminal", { mode: "cli" });
            await addInterrupted("background", { internal: true });
            await addInterrupted("elsewhere", { instance: "another" });
            for (const id of ["terminal", "background", "elsewhere", "nowhere"]) {
                expect(await statusOf(id)).toBe("gone");
            }
        });

        test("a live chat is found without reading files", async () => {
            const { store } = harness;
            store.listTasks = () => Promise.reject(new Error("Read the tasks"));
            store.listProjects = () => Promise.reject(new Error("Read the projects"));
            expect(await harness.lifecycle.chatDraftState(sessionId)).toBe("open");
        });

        test("with a task file that can't be read, nobody can tell", async () => {
            await writeFile(join(harness.tempDir, "tasks", "torn.json"), '{"id": "to');
            await expectRejects(statusOf("in-torn-task"), "can't be read");
            expect((await list()).drafts).toEqual([]);
            // What is found is open all the same.
            await addInterrupted("in-project");
            expect(await statusOf("in-project")).toBe("saved");
        });

        test("with a Master file that can't be read, nobody can tell", async () => {
            const { tempDir, store } = harness;
            await writeFile(join(tempDir, "master.json"), '[{"id": "to');
            await store.init();
            await expectRejects(statusOf("in-master"), "can't be read");
        });

        test("a chat that moves during the look-up is found", async () => {
            const { store } = harness;
            await addInterrupted("moving");
            const { sessions } = (await store.getProject(projectId)) ?? { sessions: [] };
            const listProjects = store.listProjects.bind(store);
            let isMoved = false;
            // The tasks were read before the chat came to one of them.
            store.listProjects = async (unreadable) => {
                if (!isMoved) {
                    isMoved = true;
                    await store.updateTask(taskId, (task) => ({
                        sessions: [...task.sessions, ...sessions],
                    }));
                    await store.updateProject(projectId, () => ({ sessions: [] }));
                }
                return listProjects(unreadable);
            };
            expect(await harness.lifecycle.chatDraftState("moving")).toBe("open");
        });

        test("a chat that is closing doesn't say yet", async () => {
            const { handle } = harness.driver.last();
            const closed = deferred();
            handle.closeGate = closed.promise;
            const closing = harness.router.handle(MSG.SESSION_CLOSE, { sessionId });
            await until(() => harness.sdkManager.isClosing(sessionId));
            await expectRejects(statusOf(sessionId), "can't be read");
            closed.resolve();
            await closing;
            expect(await statusOf(sessionId)).toBe("gone");
        });

        test("closing a chat doesn't wait for a save that looks for it", async () => {
            // The look-up must not need the session's queue, which closing holds.
            const release = deferred();
            const held = harness.queue.run(sessionId, () => release.promise);
            expect(await statusOf(sessionId)).toBe("saved");
            release.resolve();
            await held;
        });
    });

    describe("sending", () => {
        async function queued(): Promise<SdkQueuedPrompt[]> {
            const answer = await harness.sdkManager.subscribe("c-1", sessionId);
            return answer.kind === "snapshot" ? (answer.snapshot.queuedPrompts ?? []) : [];
        }

        test("empties the draft, and the event comes before the answer", async () => {
            const draft = await save("Fix lo");
            harness.broadcasts.length = 0;
            const heardFirst = await prompt("Fix login", { draft: sourceOf(draft) }).then(() =>
                harness.broadcasts.filter(({ type }) => type === MSG.CHAT_DRAFT_CHANGED),
            );
            expect(heardFirst.map(({ payload }) => payload)).toMatchObject([
                {
                    text: "",
                    revision: 2,
                    emptiedAt: 2,
                    devices: { mac: { messageId: MESSAGE_ID } },
                },
            ]);
            expect(harness.driver.last().handle.prompts).toEqual(["Fix login"]);
        });

        test("without a draft leaves another text, and takes the same one", async () => {
            await save("Fix login\n");
            await prompt("continue");
            expect(await textNow()).toEqual(["Fix login\n"]);
            await prompt("Fix login", { clientMessageId: undefined, mode: undefined });
            expect(await textNow()).toEqual([""]);
        });

        test("a broadcast with exactly the draft's text leaves it", async () => {
            await save("Fix login");
            await harness.router.handle(MSG.SDK_BROADCAST, {
                broadcastId: "broadcast-1",
                text: "Fix login",
            });
            expect(harness.driver.last().handle.prompts).toEqual(["Fix login"]);
            expect(await textNow()).toEqual(["Fix login"]);
        });

        test("a refused message leaves the draft", async () => {
            const draft = await save("Fix login");
            harness.driver.last().handle.promptError = new Error("no");
            await expectRejects(prompt("Fix login", { draft: sourceOf(draft) }), "no");
            expect((await list()).drafts).toEqual([draft]);
        });

        test("a steer without confirmation is in the queue: the draft is empty", async () => {
            harness.driver.configureHandle = (handle) =>
                Object.assign(handle, {
                    activeSteering: true,
                    steerPrompt: () => Promise.reject(new Error("socket reset")),
                });
            sessionId = await createChat();
            const { callbacks } = harness.driver.last();
            const startedAt = new Date().toISOString();
            callbacks.onEvent({ type: "turn.started", turnId: "t-1", startedAt });
            const draft = await save("Fix login");
            await expectRejects(
                prompt("Fix login", { mode: "steer", draft: sourceOf(draft) }),
                "Couldn't confirm",
            );
            expect(await queued()).toMatchObject([
                { text: "Fix login", clientMessageId: MESSAGE_ID, deliveryState: "uncertain" },
            ]);
            expect((await list()).drafts).toMatchObject([
                { text: "", devices: { mac: { messageId: MESSAGE_ID } } },
            ]);
        });

        test("a stop during a send keeps the message in the queue and empties the draft", async () => {
            const { handle } = harness.driver.last();
            const answer = deferred();
            handle.promptGate = answer.promise;
            const draft = await save("Fix login");
            const failure = prompt("Fix login", { draft: sourceOf(draft) }).catch(String);
            await until(() => handle.prompts.length === 1);
            await harness.lifecycle.prepareForShutdown();
            await harness.chatDrafts.stop();
            expect(await failure).toContain("Couldn't confirm");
            answer.resolve();

            const { tempDir } = harness;
            harness = await createSdkSessionHarness("", { history: true, tempDir });
            expect(await textNow()).toEqual([""]);
            await harness.store.reconcileInterruptedSessions(config.instanceId, "next-boot");
            await harness.router.handle(MSG.SESSION_RESUME, { sessionId });
            expect(await queued()).toMatchObject([
                { text: "Fix login", clientMessageId: MESSAGE_ID },
            ]);
        });

        for (const outcome of ["rejects", "never settles"] as const) {
            test(`a message that a stop can't save stays in the draft, the driver ${outcome}`, async () => {
                const { store, tempDir } = harness;
                const { handle } = harness.driver.last();
                const answer = deferred();
                handle.promptGate = answer.promise;
                if (outcome === "rejects") {
                    handle.close = async () => answer.reject(new Error("process gone"));
                }
                const draft = await save("Fix login");
                const failure = prompt("Fix login", { draft: sourceOf(draft) }).catch(String);
                await until(() => handle.prompts.length === 1);
                const append = store.appendSdkSessionEvents.bind(store);
                store.appendSdkSessionEvents = () => Promise.reject(new Error("disk full"));
                await harness.lifecycle.prepareForShutdown();
                expect(await failure).toContain("Couldn't confirm");
                store.appendSdkSessionEvents = append;
                answer.resolve();
                expect((await list()).drafts).toMatchObject([{ text: "Fix login", revision: 1 }]);
                expect(await store.readSdkSessionEvents(taskId, sessionId)).not.toContainEqual(
                    expect.stringContaining("Fix login"),
                );
                await harness.chatDrafts.stop();
                harness = await createSdkSessionHarness("", { history: true, tempDir });
                expect(await textNow()).toEqual(["Fix login"]);
            });
        }

        test("a send that failed before the stop began counts as sent only once it is saved", async () => {
            const { store, sdkManager, lifecycle } = harness;
            const { handle } = harness.driver.last();
            const answer = deferred();
            handle.promptGate = answer.promise;
            const draft = await save("Fix login");
            const failure = prompt("Fix login", { draft: sourceOf(draft) }).catch(String);
            await until(() => handle.prompts.length === 1);
            sdkManager.beginStopping();
            answer.reject(new Error("process gone"));
            await Bun.sleep(1);
            store.appendSdkSessionEvents = () => Promise.reject(new Error("disk full"));
            await lifecycle.prepareForShutdown();
            expect(await failure).toContain("Couldn't confirm");
            expect(await textNow()).toEqual(["Fix login"]);
        });

        test("a message that a stop saves at the second try is only in the queue", async () => {
            const { store, lifecycle } = harness;
            const { handle } = harness.driver.last();
            const answer = deferred();
            handle.promptGate = answer.promise;
            const draft = await save("Fix login");
            const failure = prompt("Fix login", { draft: sourceOf(draft) }).catch(String);
            await until(() => handle.prompts.length === 1);
            const append = store.appendSdkSessionEvents.bind(store);
            store.appendSdkSessionEvents = () => {
                store.appendSdkSessionEvents = append;
                return Promise.reject(new Error("busy"));
            };
            await lifecycle.prepareForShutdown();
            expect(await failure).toContain("Couldn't confirm");
            answer.resolve();
            expect(await textNow()).toEqual([""]);
            const records = await store.readSdkSessionEvents(taskId, sessionId);
            expect(records.join("\n")).toContain(MESSAGE_ID);
        });

        test("a draft that can't be emptied doesn't fail the send", async () => {
            const draft = await save("Fix login");
            const dir = join(harness.tempDir, "chat-drafts");
            await rm(dir, { recursive: true });
            await writeFile(dir, "in the way");
            expect(await prompt("Fix login", { draft: sourceOf(draft) })).toMatchObject({
                success: true,
            });
        });
    });
});
