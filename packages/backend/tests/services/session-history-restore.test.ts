import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { SessionRef } from "@taskflow/shared";
import { readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { config } from "../../src/config";
import { createSdkSessionHarness } from "../fake-sdk";
import { expectRejects } from "../expect-rejects";

const TURN = '{"seq":1,"event":{"type":"turn.started","turnId":"1"}}\n';

describe("resuming a chat whose entry is still in history", () => {
    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let taskId: string;

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-history-restore-", { history: true });
        const { store, projectPath, closedChats, tempDir } = harness;
        const project = await store.addProject({ name: "P", path: projectPath });
        const task = await store.createTask({ projectId: project.id, title: "T", description: "" });
        taskId = task.id;
        const ref: SessionRef = {
            id: "s1",
            type: "claude",
            mode: "sdk",
            label: "Chat",
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: config.instanceId,
            state: "interrupted",
            nativeSessionId: "native-1",
            cwd: projectPath,
            agentOptions: { type: "claude" },
        };
        // What a start-up repair that could not copy the transcript leaves behind.
        await writeFile(join(tempDir, "session-logs", `${taskId}--s1.sdk.jsonl`), TURN);
        await closedChats.put({
            version: 1,
            ref,
            owner: { taskId },
            closedAt: "2026-12-20T10:00:00.000Z",
        });
        await closedChats.patch("s1", (entry) => ({ ...entry, returning: true }));
        await store.updateTask(taskId, { sessions: [ref] });
    });
    afterEach(async () => {
        await harness.sdkManager.stopAllSessions();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    it("brings its transcript back first", async () => {
        const { lifecycle, closedChats, store } = harness;
        await lifecycle.resumeSession("s1");
        expect(closedChats.get("s1")).toBeUndefined();
        expect((await store.readSdkSessionEvents(taskId, "s1"))[0]).toBe(TURN.trim());
    });

    it("does not start the agent when that fails, and can be tried again", async () => {
        const { lifecycle, store, driver, tempDir } = harness;
        const attach = store.attachSdkTranscript.bind(store);
        store.attachSdkTranscript = () => Promise.reject(new Error("disk error"));

        await expectRejects(lifecycle.resumeSession("s1"), "disk error");
        expect(driver.instances).toHaveLength(0);
        expect(
            await readFile(
                join(tempDir, "closed-chats", config.instanceId, "s1", "transcript.sdk.jsonl"),
                "utf-8",
            ),
        ).toBe(TURN);

        store.attachSdkTranscript = attach;
        await lifecycle.resumeSession("s1");
        expect((await store.readSdkSessionEvents(taskId, "s1"))[0]).toBe(TURN.trim());
    });

    it("gives way to an archive that starts while it waits for the transcript", async () => {
        const { lifecycle, store, driver } = harness;
        const attach = store.attachSdkTranscript.bind(store);
        let entered!: () => void;
        const waiting = new Promise<void>((resolve) => (entered = resolve));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        store.attachSdkTranscript = async (...args) => {
            entered();
            await gate;
            await attach(...args);
        };

        const resumed = lifecycle.resumeSession("s1").then(
            () => "resumed",
            (error: unknown) => String(error),
        );
        await waiting;
        const archived = lifecycle.withTaskCascadeRemoval(taskId, () => store.archiveTask(taskId), {
            chats: "keep",
        });
        await Bun.sleep(20);
        release();

        expect(await resumed).toBe("Error: Owner is being removed");
        await archived;
        expect(driver.instances).toHaveLength(0);
    });
});

describe("restoring a chat from history", () => {
    const AT = "2026-12-20T10:00:00.000Z";
    const GONE = "The agent no longer has this conversation.";
    const NOT_REOPENED = "The agent couldn't reopen this conversation.";
    const MOBILE = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" } as const;

    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let projectId: string;
    let taskId: string;
    let conversation: boolean | null;
    let lookups: unknown[][];
    let whileLooking: () => void;

    const historyTranscript = (id = "s1") =>
        join(harness.tempDir, "closed-chats", config.instanceId, id, "transcript.sdk.jsonl");
    const openRef = async (id = "s1") =>
        (await harness.store.getTask(taskId))?.sessions.find((session) => session.id === id);
    const settle = () => harness.lifecycle.drainSessionOutput();
    const outcomeOf = (promise: Promise<unknown>) =>
        promise.then(
            (value) => value,
            (error: unknown) => String(error),
        );

    /** A chat in history, written by hand. */
    async function addEntry(overrides: Partial<SessionRef> = {}, owner = { taskId }) {
        const ref: SessionRef = {
            id: "s1",
            type: "claude",
            mode: "sdk",
            label: "Named chat",
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: config.instanceId,
            nativeSessionId: "native-1",
            cwd: harness.projectPath,
            agentOptions: { type: "claude" },
            ...overrides,
        };
        if (ref.mode === "sdk") {
            await writeFile(
                join(harness.tempDir, "session-logs", `${owner.taskId}--${ref.id}.sdk.jsonl`),
                TURN,
            );
        }
        await harness.closedChats.put({ version: 1, ref, owner, closedAt: AT });
        return ref;
    }

    /** Holds the driver's start until `release`, which can also make it fail. */
    function holdDriver() {
        let release!: (error?: Error) => void;
        const gate = new Promise<Error | undefined>((resolve) => (release = resolve));
        let entered!: () => void;
        const starting = new Promise<void>((resolve) => (entered = resolve));
        let starts = 0;
        harness.driver.beforeStart = async () => {
            starts++;
            entered();
            const error = await gate;
            if (error) throw error;
        };
        return { starting, release, starts: () => starts };
    }

    async function expectOnlyInHistory(id = "s1") {
        expect(await openRef(id)).toBeUndefined();
        expect(harness.closedChats.get(id)?.returning).toBeUndefined();
        expect(await readFile(historyTranscript(id), "utf-8")).toBe(TURN);
    }

    beforeEach(async () => {
        conversation = null;
        lookups = [];
        whileLooking = () => {};
        harness = await createSdkSessionHarness("taskflow-history-restore-", {
            history: true,
            nativeConversationExists: async (...args) => {
                lookups.push(args);
                whileLooking();
                return conversation;
            },
        });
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
        it("continues under the same id, with its label and transcript", async () => {
            const { lifecycle, closedChats, store, driver, broadcasts } = harness;
            await addEntry({ agentHomeDir: harness.tempDir });
            broadcasts.length = 0;
            expect(await lifecycle.restoreClosedChat("s1")).toEqual({
                sessionId: "s1",
                outcome: "resumed",
            });
            expect(lookups).toEqual([["claude", "native-1", { homeDir: harness.tempDir }]]);
            expect(driver.instances).toHaveLength(1);
            expect(driver.last().ctx.resumeNativeSessionId).toBe("native-1");
            expect(closedChats.get("s1")).toBeUndefined();
            expect((await store.readSdkSessionEvents(taskId, "s1"))[0]).toBe(TURN.trim());
            const ref = await openRef();
            expect(ref).toMatchObject({ label: "Named chat", state: "live" });
            expect(ref?.closedAt).toBeUndefined();
            expect(ref?.restoreError).toBeUndefined();
            expect(
                broadcasts
                    .filter((event) => event.type === MSG.CLOSED_CHATS_CHANGED)
                    .map((event) => event.payload),
            ).toEqual([{ taskId }]);
        });

        it("starts without the unsent text it had when it was closed", async () => {
            const { lifecycle, chatDrafts } = harness;
            await addEntry();
            // As left by a clean-up that failed.
            await writeFile(
                join(harness.tempDir, "chat-drafts", "s1.json"),
                JSON.stringify({
                    sessionId: "s1",
                    draftId: "d1",
                    revision: 1,
                    text: "Old text",
                    tooLong: false,
                    emptiedAt: 0,
                    editedAt: AT,
                    editedBy: "mac",
                    left: true,
                    textRevision: 1,
                    devices: {},
                }),
            );
            await chatDrafts.init();
            expect(chatDrafts.list().drafts).toHaveLength(1);

            const forget = chatDrafts.forget.bind(chatDrafts);
            const isListedAtForget: boolean[] = [];
            chatDrafts.forget = async (id) => {
                isListedAtForget.push((await openRef(id)) !== undefined);
                await forget(id);
            };
            await lifecycle.restoreClosedChat("s1");
            // Later it could take a text that was typed after the restore.
            expect(isListedAtForget).toEqual([false]);
            expect(chatDrafts.list().drafts).toEqual([]);
        });

        it("brings a queued message back without sending it", async () => {
            const { lifecycle, sdkManager, driver } = harness;
            const { sessionId } = await lifecycle.createSessionWithMeta({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
            });
            await sdkManager.sendPrompt(sessionId, "first");
            driver.last().callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: AT });
            await sdkManager.sendPrompt(sessionId, "later");
            await lifecycle.closeClientSession(sessionId);

            expect((await lifecycle.restoreClosedChat(sessionId)).outcome).toBe("resumed");
            const answer = await sdkManager.subscribe("c1", sessionId);
            if (answer.kind !== "snapshot") throw new Error("no snapshot");
            expect(answer.snapshot.queuedPrompts?.map((prompt) => prompt.text)).toEqual(["later"]);
            expect(answer.snapshot.queueHeld).toBe(true);
            expect(driver.instances).toHaveLength(2);
            expect(driver.last().handle.prompts).toEqual([]);
        });

        it("closes requests for a key, but keeps an answer that hadn't arrived", async () => {
            const { lifecycle, sdkManager, driver, store } = harness;
            const { sessionId } = await lifecycle.createSessionWithMeta({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
            });
            const { callbacks } = driver.last();
            callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: AT });
            const states = ["pending", "queued", "sending", "unconfirmed", "sent"] as const;
            for (const state of states) {
                await sdkManager.openSecretRequest(sessionId, state, { label: "K", reason: "R" });
                if (state === "pending") continue;
                await sdkManager.changeSecretRequest(sessionId, state, (current) => ({
                    ...current,
                    status: "declined",
                    delivery: state,
                }));
            }
            // The agent ends by itself, so nothing settles the requests.
            callbacks.onExit(0);
            await settle();
            expect(harness.closedChats.get(sessionId)).toBeDefined();

            expect((await lifecycle.restoreClosedChat(sessionId)).outcome).toBe("resumed");
            const summary = states.map((id) => {
                const item = sdkManager.getSecretRequest(sessionId, id);
                return [id, item?.status, item?.delivery];
            });
            expect(summary).toEqual([
                ["pending", "cancelled", undefined],
                ["queued", "declined", "unconfirmed"],
                ["sending", "declined", "unconfirmed"],
                ["unconfirmed", "declined", "unconfirmed"],
                ["sent", "declined", "sent"],
            ]);
            const saved = (await store.readSdkSessionEvents(taskId, sessionId)).join("\n");
            expect(saved).toContain('"status":"cancelled"');

            // "Send again" on one of the cards.
            expect(driver.last().handle.prompts).toEqual([]);
            await sdkManager.changeSecretRequest(sessionId, "queued", (current) => ({
                ...current,
                delivery: "queued",
            }));
            await settle();
            await settle();
            expect(driver.last().handle.prompts).toHaveLength(1);
            expect(driver.last().handle.prompts[0]).toStartWith("[request_secret queued]");
        });

        it("starts one agent for two calls, also when the entry is gone by the second", async () => {
            const { lifecycle, closedChats } = harness;
            await addEntry();
            const held = holdDriver();
            const first = lifecycle.restoreClosedChat("s1");
            await held.starting;
            expect(closedChats.get("s1")).toBeUndefined();
            const second = lifecycle.restoreClosedChat("s1");
            await Bun.sleep(10);
            held.release();
            const resumed = { sessionId: "s1", outcome: "resumed" as const };
            expect(await Promise.all([first, second])).toEqual([resumed, resumed]);
            expect(held.starts()).toBe(1);
            // And once it runs.
            expect(await lifecycle.restoreClosedChat("s1")).toEqual(resumed);
            expect(held.starts()).toBe(1);
        });

        it("opens read-only for both calls when the agent doesn't start", async () => {
            const { lifecycle, closedChats } = harness;
            await addEntry();
            const held = holdDriver();
            const calls = [lifecycle.restoreClosedChat("s1")];
            await held.starting;
            calls.push(lifecycle.restoreClosedChat("s1"));
            await Bun.sleep(10);
            held.release(new Error("No conversation found with session ID: native-1"));
            const readOnly = { sessionId: "s1", outcome: "read-only" as const, reason: GONE };
            expect(await Promise.all(calls)).toEqual([readOnly, readOnly]);
            expect(await openRef()).toMatchObject({
                state: "interrupted",
                restoreError: GONE,
                closedAt: AT,
            });

            await lifecycle.closeClientSession("s1");
            expect(closedChats.get("s1")).toMatchObject({ closedAt: AT, restoreError: GONE });
        });

        it("forgets the error once a later resume works", async () => {
            const { lifecycle, driver } = harness;
            await addEntry();
            driver.beforeStart = () => Promise.reject(new Error("offline"));
            expect(await lifecycle.restoreClosedChat("s1")).toMatchObject({
                outcome: "read-only",
                reason: "offline",
            });
            driver.beforeStart = null;
            await lifecycle.resumeSession("s1");
            const ref = await openRef();
            expect(ref?.state).toBe("live");
            expect(ref?.closedAt).toBeUndefined();
            expect(ref?.restoreError).toBeUndefined();
        });

        it("refuses a Resume pressed elsewhere while it starts", async () => {
            const { lifecycle } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = lifecycle.restoreClosedChat("s1");
            await held.starting;
            await expectRejects(lifecycle.resumeSession("s1"), "already in progress");
            held.release();
            expect((await restored).outcome).toBe("resumed");
            expect(held.starts()).toBe(1);
        });

        it("goes back into history without an error when it is closed while it starts", async () => {
            const { lifecycle, closedChats } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = outcomeOf(lifecycle.restoreClosedChat("s1"));
            await held.starting;
            const closed = lifecycle.closeClientSession("s1");
            await Bun.sleep(10);
            held.release();
            await closed;
            expect(await restored).toBeString();
            expect(await openRef()).toBeUndefined();
            expect(closedChats.get("s1")).toBeDefined();
            expect(closedChats.get("s1")?.restoreError).toBeUndefined();
            harness.driver.beforeStart = null;
            expect((await lifecycle.restoreClosedChat("s1")).outcome).toBe("resumed");
        });

        it("starts no second agent for a Resume while a close cancels the restore", async () => {
            const { lifecycle, closedChats } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = outcomeOf(lifecycle.restoreClosedChat("s1"));
            await held.starting;
            const closed = lifecycle.closeClientSession("s1");
            const resumed = outcomeOf(lifecycle.resumeSession("s1"));
            await Bun.sleep(30);
            held.release();
            await Promise.all([closed, restored]);
            expect(await resumed).toBe("Error: Session not found: s1");
            expect(held.starts()).toBe(1);
            expect(closedChats.get("s1")).toBeDefined();
        });

        it("waits for a close that is still stopping the agent", async () => {
            const { lifecycle, driver } = harness;
            await addEntry();
            await lifecycle.restoreClosedChat("s1");
            let release!: () => void;
            driver.last().handle.closeGate = new Promise((resolve) => (release = resolve));
            const closed = lifecycle.closeClientSession("s1");
            const restored = lifecycle.restoreClosedChat("s1");
            await Bun.sleep(30);
            release();
            await closed;
            expect((await restored).outcome).toBe("resumed");
            expect(driver.instances).toHaveLength(2);
        });

        it("goes into history when another instance archives the task while it starts", async () => {
            const { lifecycle, store, closedChats } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = outcomeOf(lifecycle.restoreClosedChat("s1"));
            await held.starting;
            await store.archiveTask(taskId);
            held.release();
            expect(await restored).toBeString();
            expect(closedChats.get("s1")).toMatchObject({ closedAt: AT });
            expect(await readFile(historyTranscript(), "utf-8")).toBe(TURN);
            expect((await store.getArchived(taskId))?.sessions).toEqual([]);
        });

        it("stays in history while a restart holds launches, and restores after it", async () => {
            const { lifecycle, driver } = harness;
            await addEntry();
            lifecycle.setLaunchFence(true);
            await expectRejects(lifecycle.restoreClosedChat("s1"), "Taskflow is restarting");
            await expectOnlyInHistory();
            expect(driver.instances).toHaveLength(0);

            lifecycle.setLaunchFence(false);
            expect((await lifecycle.restoreClosedChat("s1")).outcome).toBe("resumed");
        });

        it("is open without a failure on it when a restart cuts its start off", async () => {
            const { lifecycle, store } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = outcomeOf(lifecycle.restoreClosedChat("s1"));
            await held.starting;
            lifecycle.setLaunchFence(true);
            held.release();
            expect(await restored).toBeString();
            const [ref] = (await store.getTask(taskId))?.sessions ?? [];
            expect(ref).toMatchObject({ id: "s1", state: "interrupted" });
            expect(ref?.restoreError).toBeUndefined();
        });

        it("stays in history when another instance archives the task during the move", async () => {
            const { lifecycle, store, driver, chatDrafts } = harness;
            await addEntry();
            const attach = store.attachSdkTranscript.bind(store);
            let typed: unknown;
            store.attachSdkTranscript = async (...args) => {
                await attach(...args);
                typed = await chatDrafts.save({
                    sessionId: "s1",
                    deviceId: "mac",
                    saveId: "save-1",
                    base: null,
                    text: "Fix login",
                    editedAgoMs: 0,
                });
                await store.archiveTask(taskId);
            };
            await expectRejects(lifecycle.restoreClosedChat("s1"), "This task is archived");
            await expectOnlyInHistory();
            expect((await store.getArchived(taskId))?.sessions).toEqual([]);
            expect(driver.instances).toHaveLength(0);
            // Typed while the chat was on the open list for a moment.
            expect(typed).toMatchObject({ status: "saved" });
            expect(chatDrafts.list().drafts).toEqual([]);
        });

        it("makes expiry and Delete wait, and then find nothing", async () => {
            const { lifecycle, store, closedChats } = harness;
            await addEntry();
            await closedChats.patch("s1", (entry) => ({
                ...entry,
                closedAt: "2020-01-01T10:00:00.000Z",
            }));
            const attach = store.attachSdkTranscript.bind(store);
            let entered!: () => void;
            const waiting = new Promise<void>((resolve) => (entered = resolve));
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            store.attachSdkTranscript = async (...args) => {
                entered();
                await gate;
                await attach(...args);
            };
            const restored = lifecycle.restoreClosedChat("s1");
            await waiting;
            const deleted = outcomeOf(lifecycle.deleteClosedChat("s1"));
            const purged = lifecycle.purgeClosedChats();
            await Bun.sleep(10);
            release();
            expect((await restored).outcome).toBe("resumed");
            expect(await deleted).toBe("Error: This chat is no longer in history.");
            await purged;
            expect(await openRef()).toBeDefined();
            expect((await store.readSdkSessionEvents(taskId, "s1"))[0]).toBe(TURN.trim());
        });

        it("stays in history when the transcript can't be copied", async () => {
            const { lifecycle, store, driver } = harness;
            await addEntry();
            store.attachSdkTranscript = () => Promise.reject(new Error("disk error"));
            await expectRejects(lifecycle.restoreClosedChat("s1"), "disk error");
            await expectOnlyInHistory();
            expect(driver.instances).toHaveLength(0);
        });

        for (const known of [null, false]) {
            it(`stays in history when an archive starts during the move (conversation: ${known})`, async () => {
                const { lifecycle, store, driver } = harness;
                await addEntry();
                conversation = known;
                const attach = store.attachSdkTranscript.bind(store);
                let archived: Promise<unknown> | undefined;
                store.attachSdkTranscript = async (...args) => {
                    await attach(...args);
                    archived = lifecycle.withTaskCascadeRemoval(
                        taskId,
                        () => store.archiveTask(taskId),
                        { chats: "keep" },
                    );
                    await Bun.sleep(20);
                };
                await expectRejects(lifecycle.restoreClosedChat("s1"), "Owner is being removed");
                await archived;
                await expectOnlyInHistory();
                expect((await store.getArchived(taskId))?.sessions).toEqual([]);
                expect(driver.instances).toHaveLength(0);
            });
        }

        it("is open when only the entry can't be deleted", async () => {
            const { lifecycle, closedChats } = harness;
            await addEntry();
            const forget = closedChats.forget.bind(closedChats);
            closedChats.forget = async (id) => {
                await forget(id);
                throw new Error("busy");
            };
            expect((await lifecycle.restoreClosedChat("s1")).outcome).toBe("resumed");
        });

        for (const [name, overrides, reason] of [
            ["its conversation is gone", {}, GONE],
            [
                "it has no native id",
                { nativeSessionId: undefined },
                "The agent never reported its conversation.",
            ],
            [
                "its folder is gone",
                { cwd: "/nowhere/at/all" },
                "The folder /nowhere/at/all no longer exists.",
            ],
        ] as const) {
            it(`opens read-only when ${name}`, async () => {
                const { lifecycle, closedChats, driver, store } = harness;
                conversation = false;
                await addEntry(overrides);
                expect(await lifecycle.restoreClosedChat("s1")).toEqual({
                    sessionId: "s1",
                    outcome: "read-only",
                    reason,
                });
                expect(driver.instances).toHaveLength(0);
                expect(closedChats.get("s1")).toBeUndefined();
                expect(await openRef()).toMatchObject({
                    state: "interrupted",
                    restoreError: reason,
                    closedAt: AT,
                });
                expect((await store.readSdkSessionEvents(taskId, "s1"))[0]).toBe(TURN.trim());
                // Clicking the row on another device that has not heard yet.
                expect((await lifecycle.restoreClosedChat("s1")).reason).toBe(reason);
            });
        }
    });

    describe("terminal chats", () => {
        const addCliEntry = (overrides: Partial<SessionRef> = {}) =>
            addEntry({ mode: "cli", messaged: true, ...overrides });

        it("resumes the agent's conversation", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            await addCliEntry();
            expect((await lifecycle.restoreClosedChat("s1", { cols: 90, rows: 30 })).outcome).toBe(
                "resumed",
            );
            const args = ptyManager.spawns[0]?.args ?? [];
            expect(args.join(" ")).toContain("--resume");
            expect(args.join(" ")).toContain("native-1");
            expect(closedChats.get("s1")).toBeUndefined();
            const ref = await openRef();
            expect(ref).toMatchObject({ state: "live", messaged: true });
            expect(ref?.closedAt).toBeUndefined();
        });

        it("stays in history when Pi's file is missing", async () => {
            const { lifecycle, ptyManager, closedChats, broadcasts } = harness;
            await addCliEntry({
                type: "pi",
                nativeSessionId: join(harness.tempDir, "gone.jsonl"),
                agentOptions: { type: "pi" },
            });
            conversation = false;
            broadcasts.length = 0;
            expect(await lifecycle.restoreClosedChat("s1")).toEqual({
                sessionId: "s1",
                outcome: "not-restorable",
                reason: GONE,
            });
            expect(ptyManager.spawns).toHaveLength(0);
            expect(closedChats.get("s1")).toMatchObject({ closedAt: AT, restoreError: GONE });
            expect(await openRef()).toBeUndefined();
            expect(broadcasts.map((event) => event.type)).toEqual([MSG.CLOSED_CHATS_CHANGED]);
            // Trying again can still work.
            conversation = true;
            expect((await lifecycle.restoreClosedChat("s1")).outcome).toBe("resumed");
        });

        it("is back in history with a reason when the agent fails at once", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            await addCliEntry();
            await lifecycle.restoreClosedChat("s1");
            ptyManager.exit("s1", 1);
            await settle();
            expect(await openRef()).toBeUndefined();
            expect(closedChats.get("s1")).toMatchObject({
                closedAt: AT,
                restoreError: NOT_REOPENED,
            });
        });

        it("is closed normally when the agent ends well, was used, or was closed", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            const ends = {
                well: (id: string) => ptyManager.exit(id, 0),
                used: (id: string) => {
                    ptyManager.write(id, "hi\r");
                    ptyManager.exit(id, 1);
                },
                closed: (id: string) => {
                    ptyManager.holdExits = true;
                    ptyManager.close(id);
                    ptyManager.releaseExits();
                },
            };
            for (const [id, end] of Object.entries(ends)) {
                await addCliEntry({ id });
                await lifecycle.restoreClosedChat(id);
                end(id);
                await settle();
                expect(closedChats.get(id)).toBeDefined();
                expect(closedChats.get(id)?.restoreError).toBeUndefined();
                expect(Date.parse(closedChats.get(id)?.closedAt ?? "")).toBeGreaterThan(
                    Date.parse(AT),
                );
            }
        });

        it("is back in history with the error when the process can't start", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            await addCliEntry();
            ptyManager.spawn = () => {
                throw new Error("no such command");
            };
            expect(await lifecycle.restoreClosedChat("s1")).toEqual({
                sessionId: "s1",
                outcome: "not-restorable",
                reason: "no such command",
            });
            expect(await openRef()).toBeUndefined();
            expect(closedChats.get("s1")).toMatchObject({
                closedAt: AT,
                restoreError: "no such command",
            });
        });

        it("waits for the old process, also when the close has not reached it yet", async () => {
            const { lifecycle, ptyManager, closedChats } = harness;
            const id = await lifecycle.createSession({
                owner: { taskId },
                type: "claude",
                mode: "cli",
                prompt: "hello",
            });
            ptyManager.holdExits = true;
            const put = closedChats.put.bind(closedChats);
            let restored: Promise<{ outcome: string }> | undefined;
            closedChats.put = async (entry) => {
                restored ??= lifecycle.restoreClosedChat(id);
                await Bun.sleep(10);
                await put(entry);
            };
            await lifecycle.closeClientSession(id);
            await Bun.sleep(30);
            expect(ptyManager.spawns).toHaveLength(1);
            ptyManager.releaseExits();
            expect((await restored)?.outcome).toBe("resumed");
            await settle();
            expect((await openRef(id))?.state).toBe("live");
        });

        it("waits for the old process to exit", async () => {
            const { lifecycle, ptyManager } = harness;
            const id = await lifecycle.createSession({
                owner: { taskId },
                type: "claude",
                mode: "cli",
                prompt: "hello",
            });
            ptyManager.holdExits = true;
            await lifecycle.closeClientSession(id);
            const restored = lifecycle.restoreClosedChat(id);
            await Bun.sleep(20);
            expect(ptyManager.spawns).toHaveLength(1);
            ptyManager.releaseExits();
            expect((await restored).outcome).toBe("resumed");
            expect(ptyManager.spawns).toHaveLength(2);
        });
    });

    it("needs an owner that is open", async () => {
        const { lifecycle, store } = harness;
        await addEntry();
        await expectRejects(lifecycle.restoreClosedChat("nope"), "no longer in history");
        await store.archiveTask(taskId);
        await expectRejects(
            lifecycle.restoreClosedChat("s1"),
            "This task is archived. Unarchive it to restore its chats.",
        );
        expect(harness.closedChats.get("s1")).toBeDefined();
    });

    it("refuses while the parent of its task is being removed", async () => {
        const { lifecycle, store } = harness;
        const subtask = await store.createTask({
            projectId,
            parentId: taskId,
            title: "Sub",
            description: "",
        });
        await addEntry({}, { taskId: subtask.id });
        await lifecycle.withTaskCascadeRemoval(
            taskId,
            () => expectRejects(lifecycle.restoreClosedChat("s1"), "Owner is being removed"),
            { chats: "keep" },
        );
        expect(harness.closedChats.get("s1")).toBeDefined();
    });

    it("deletes a chat for good", async () => {
        const { lifecycle, closedChats, broadcasts } = harness;
        await addEntry();
        broadcasts.length = 0;
        await lifecycle.deleteClosedChat("s1");
        expect(closedChats.all()).toEqual([]);
        expect(broadcasts).toEqual([{ type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId } }]);
        await expectRejects(lifecycle.deleteClosedChat("s1"), "no longer in history");
    });

    describe("from mobile", () => {
        it("restores and deletes chats of either kind", async () => {
            const { lifecycle, closedChats, ptyManager } = harness;
            await addEntry();
            await addEntry({ id: "s2" });
            await addEntry({ id: "cli", mode: "cli", messaged: true });
            expect((await lifecycle.restoreClosedChat("s1", { callerCtx: MOBILE })).outcome).toBe(
                "resumed",
            );
            await lifecycle.deleteClosedChat("s2", MOBILE);
            expect(closedChats.get("s2")).toBeUndefined();

            await addEntry({ id: "cli2", mode: undefined });
            expect((await lifecycle.restoreClosedChat("cli", { callerCtx: MOBILE })).outcome).toBe(
                "resumed",
            );
            expect(ptyManager.spawns.map(({ id }) => id)).toEqual(["cli"]);
            await lifecycle.deleteClosedChat("cli2", MOBILE);
            expect(closedChats.all()).toEqual([]);
        });

        it("refuses a pairing revoked while the call waits", async () => {
            const { lifecycle, closedChats, queue, activeMobileSessions } = harness;
            await addEntry();
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            const blocker = queue.run("s1", () => gate);
            const calls = [
                outcomeOf(lifecycle.restoreClosedChat("s1", { callerCtx: MOBILE })),
                outcomeOf(lifecycle.deleteClosedChat("s1", MOBILE)),
            ];
            await Bun.sleep(10);
            activeMobileSessions.delete("mob-1");
            release();
            await blocker;
            const revoked = "Error: Mobile session has been revoked";
            expect(await Promise.all(calls)).toEqual([revoked, revoked]);
            expect(closedChats.get("s1")).toBeDefined();
        });

        it("refuses a pairing revoked while it looks for the conversation or the open ref", async () => {
            const { lifecycle, closedChats, store, activeMobileSessions, driver } = harness;
            await addEntry();
            whileLooking = () => activeMobileSessions.delete("mob-1");
            conversation = false;
            await expectRejects(
                lifecycle.restoreClosedChat("s1", { callerCtx: MOBILE }),
                "revoked",
            );
            await expectOnlyInHistory();
            expect(driver.instances).toHaveLength(0);

            activeMobileSessions.add("mob-1");
            const listTasks = store.listTasks.bind(store);
            store.listTasks = (...args) => {
                activeMobileSessions.delete("mob-1");
                return listTasks(...args);
            };
            await expectRejects(lifecycle.deleteClosedChat("s1", MOBILE), "revoked");
            expect(closedChats.get("s1")).toBeDefined();
        });

        it("refuses it for a restore that somebody else began, too", async () => {
            const { lifecycle, activeMobileSessions } = harness;
            await addEntry();
            const held = holdDriver();
            const restored = lifecycle.restoreClosedChat("s1");
            await held.starting;
            activeMobileSessions.delete("mob-1");
            await expectRejects(
                lifecycle.restoreClosedChat("s1", { callerCtx: MOBILE }),
                "revoked",
            );
            held.release();
            expect((await restored).outcome).toBe("resumed");
        });
    });
});

describe("the notification setting of a chat", () => {
    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let projectId: string;
    let taskId: string;

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-chat-notifications-", { history: true });
        const project = await harness.store.addProject({ name: "P", path: harness.projectPath });
        projectId = project.id;
        taskId = (await harness.store.createTask({ projectId, title: "T", description: "" })).id;
    });
    afterEach(async () => {
        await harness.sdkManager.stopAllSessions();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const refOf = async (id: string, owner = taskId) =>
        (await harness.store.getTask(owner))?.sessions.find((session) => session.id === id);

    async function addInterrupted(mode: "sdk" | "cli", overrides: Partial<SessionRef> = {}) {
        const ref: SessionRef = {
            id: "s1",
            type: "claude",
            mode,
            label: "Chat",
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: config.instanceId,
            state: "interrupted",
            nativeSessionId: "native-1",
            cwd: harness.projectPath,
            agentOptions: { type: "claude" },
            messaged: true,
            ...overrides,
        };
        // An SDK chat without a turn doesn't go into history.
        const log = join(harness.tempDir, "session-logs", `${taskId}--s1.sdk.jsonl`);
        if (mode === "sdk") await writeFile(log, TURN);
        await harness.store.updateTask(taskId, { sessions: [ref] });
    }

    for (const mode of ["sdk", "cli"] as const) {
        it(`survives a resume (${mode})`, async () => {
            await addInterrupted(mode, { notifications: "on" });
            await harness.lifecycle.resumeSession("s1");
            expect(await refOf("s1")).toMatchObject({ state: "live", notifications: "on" });
        });

        it(`survives a close and a restore from history (${mode})`, async () => {
            const { lifecycle, closedChats } = harness;
            await addInterrupted(mode);
            await lifecycle.resumeSession("s1");
            expect(await lifecycle.setSessionNotifications("s1", "off")).toBe(true);
            await lifecycle.closeClientSession("s1");
            await lifecycle.drainSessionOutput();
            expect(closedChats.get("s1")?.ref.notifications).toBe("off");
            expect((await lifecycle.restoreClosedChat("s1")).outcome).toBe("resumed");
            expect(await refOf("s1")).toMatchObject({ state: "live", notifications: "off" });
        });

        it(`survives a move to another task (${mode})`, async () => {
            const { lifecycle, store } = harness;
            await addInterrupted(mode, { notifications: "on" });
            await lifecycle.resumeSession("s1");
            const other = await store.createTask({ projectId, title: "Other", description: "" });
            await lifecycle.moveSession("s1", { taskId: other.id });
            expect((await refOf("s1", other.id))?.notifications).toBe("on");
        });
    }

    it("is kept when another instance changes it during a move", async () => {
        const { lifecycle, store } = harness;
        await addInterrupted("sdk");
        await lifecycle.resumeSession("s1");
        const other = await store.createTask({ projectId, title: "Other", description: "" });
        const update = store.updateTask.bind(store);
        // After the chat was written to its new task, before it leaves the old one.
        store.updateTask = async (...args: Parameters<typeof update>) => {
            const result = await update(...args);
            if (args[0] === other.id) {
                store.updateTask = update;
                const ref = await refOf("s1");
                if (ref) await update(taskId, { sessions: [{ ...ref, notifications: "on" }] });
            }
            return result;
        };
        await lifecycle.moveSession("s1", { taskId: other.id });
        expect(await refOf("s1", other.id)).toMatchObject({ label: "Chat", notifications: "on" });
    });

    it("is kept when another instance changes it while the chat closes", async () => {
        const { lifecycle, store, closedChats } = harness;
        await addInterrupted("sdk", { notifications: "on" });
        await lifecycle.resumeSession("s1");
        const put = closedChats.put.bind(closedChats);
        closedChats.put = async (entry) => {
            await put(entry);
            await store.updateTask(taskId, (task) => ({
                sessions: task.sessions.map((ref) => ({ ...ref, notifications: "off" })),
            }));
        };
        await lifecycle.closeClientSession("s1");
        expect(closedChats.get("s1")?.ref).toMatchObject({ label: "Chat", notifications: "off" });
    });

    it("is there after a restart, and gone once it is back to the default", async () => {
        const { lifecycle, tempDir } = harness;
        await addInterrupted("sdk");
        await lifecycle.setSessionNotifications("s1", "on");
        const reread = async () => {
            const { store } = await createSdkSessionHarness("", { history: true, tempDir });
            return (await store.getTask(taskId))?.sessions[0];
        };
        expect(await reread()).toMatchObject({ id: "s1", notifications: "on" });
        await lifecycle.setSessionNotifications("s1", null);
        expect(await reread()).not.toHaveProperty("notifications");
    });

    describe("changed while the chat resumes", () => {
        for (const [from, to] of [
            [undefined, "on"],
            ["on", null],
        ] as const) {
            it(`keeps the new value of an SDK chat: ${from ?? "default"} to ${to ?? "default"}`, async () => {
                const { lifecycle, driver } = harness;
                await addInterrupted("sdk", { notifications: from });
                driver.beforeStart = async () => {
                    expect(await lifecycle.setSessionNotifications("s1", to)).toBe(true);
                };
                await lifecycle.resumeSession("s1");
                const ref = await refOf("s1");
                expect(ref?.state).toBe("live");
                expect(ref?.notifications).toBe(to ?? undefined);
            });

            it(`keeps the new value of a terminal chat: ${from ?? "default"} to ${to ?? "default"}`, async () => {
                const { lifecycle, ptyManager } = harness;
                await addInterrupted("cli", { notifications: from });
                const spawn = ptyManager.spawn.bind(ptyManager);
                let changed: Promise<boolean> | undefined;
                ptyManager.spawn = (opts) => {
                    // Queued before the start publishes the chat.
                    changed = lifecycle.setSessionNotifications("s1", to);
                    return spawn(opts);
                };
                await lifecycle.resumeSession("s1");
                expect(await changed).toBe(true);
                const ref = await refOf("s1");
                expect(ref?.state).toBe("live");
                expect(ref?.notifications).toBe(to ?? undefined);
            });
        }

        it("keeps the new value when the agent doesn't start", async () => {
            const { lifecycle, driver } = harness;
            await addInterrupted("sdk");
            driver.beforeStart = async () => {
                await lifecycle.setSessionNotifications("s1", "on");
                throw new Error("offline");
            };
            await expectRejects(lifecycle.resumeSession("s1"), "offline");
            expect(await refOf("s1")).toMatchObject({ state: "interrupted", notifications: "on" });
        });
    });

    describe("copied from the chat that starts another", () => {
        const startFrom = (notificationsFrom: string) =>
            harness.lifecycle.createSession({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
                notificationsFrom,
            });

        it("finds a terminal chat that closed", async () => {
            const { lifecycle, closedChats } = harness;
            await addInterrupted("cli", { notifications: "on" });
            await lifecycle.resumeSession("s1");
            await lifecycle.closeClientSession("s1");
            await lifecycle.drainSessionOutput();
            expect(closedChats.get("s1")).toBeDefined();
            expect((await refOf(await startFrom("s1")))?.notifications).toBe("on");
        });

        it("has the value set while that chat resumes, not the one from before", async () => {
            const { lifecycle, driver } = harness;
            await addInterrupted("sdk", { notifications: "off" });
            let started: string | undefined;
            driver.beforeStart = async () => {
                driver.beforeStart = null;
                await lifecycle.setSessionNotifications("s1", "on");
                started = await startFrom("s1");
            };
            await lifecycle.resumeSession("s1");
            expect((await refOf(started ?? ""))?.notifications).toBe("on");
        });

        it("waits for a move that hides that chat", async () => {
            const { lifecycle, store } = harness;
            await addInterrupted("sdk", { notifications: "on" });
            await lifecycle.resumeSession("s1");
            const other = await store.createTask({ projectId, title: "Other", description: "" });
            const listTasks = store.listTasks.bind(store);
            const moveHistory = store.moveSessionHistory.bind(store);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            const moving = new Promise<void>((entered) => {
                store.moveSessionHistory = async (...args) => {
                    // The new task was read before the chat arrived, the old one after it left.
                    store.listTasks = async () =>
                        (await listTasks()).map((task) => ({ ...task, sessions: [] }));
                    entered();
                    await gate;
                    await moveHistory(...args);
                    store.listTasks = listTasks;
                };
            });
            const moved = lifecycle.moveSession("s1", { taskId: other.id });
            await moving;
            const started = startFrom("s1");
            await Bun.sleep(20);
            release();
            await moved;
            expect((await refOf(await started))?.notifications).toBe("on");
        });

        it("is the default when that chat never started", async () => {
            const { driver } = harness;
            await addInterrupted("sdk", { notifications: "on" });
            let failedId = "";
            driver.beforeStart = async (ctx) => {
                driver.beforeStart = null;
                failedId = ctx.sessionId;
                throw new Error("offline");
            };
            await expectRejects(startFrom("s1"), "offline");
            expect(failedId).not.toBe("");
            expect((await refOf(await startFrom(failedId)))?.notifications).toBeUndefined();
        });
    });
});
