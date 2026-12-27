import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { SessionRef } from "@taskflow/shared";
import { readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { config } from "../../src/config";
import { createSdkSessionHarness } from "../fake-sdk";
import { expectRejects } from "../expect-rejects";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const AT = "2026-12-20T10:00:00.000Z";

describe("naming a chat", () => {
    let harness: Harness;
    let taskId: string;
    /** What the naming agent answers. */
    let generate: (message: string) => Promise<string>;
    let messages: string[];
    let prefaces: Array<string | undefined>;
    let nativeMessage: string | null | Promise<string | null>;

    beforeEach(async () => {
        messages = [];
        prefaces = [];
        nativeMessage = null;
        generate = async () => "Fix login test";
        harness = await createSdkSessionHarness("taskflow-chat-namer-", {
            history: true,
            generateChatName: (message, preface) => {
                messages.push(message);
                prefaces.push(preface);
                return generate(message);
            },
            readFirstNativeMessage: async () => nativeMessage,
        });
        const project = await harness.store.addProject({ name: "P", path: harness.projectPath });
        taskId = (
            await harness.store.createTask({ projectId: project.id, title: "T", description: "" })
        ).id;
    });
    afterEach(async () => {
        harness.ptyManager.releaseExits();
        harness.ptyManager.closeAll();
        await harness.sdkManager.stopAllSessions();
        await harness.lifecycle.drainSessionOutput();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const startSdk = async (label?: string) =>
        (
            await harness.lifecycle.createSessionWithMeta({
                owner: { taskId },
                type: "claude",
                mode: "sdk",
                label,
            })
        ).sessionId;
    const startCli = (extra: { prompt?: string; label?: string } = {}) =>
        harness.lifecycle.createSession({
            owner: { taskId },
            type: "claude",
            mode: "cli",
            ...extra,
        });
    let messageCount = 0;
    /** The driver records a message of the user. */
    function say(text: string) {
        const turnId = `turn-${++messageCount}`;
        const { callbacks } = harness.driver.last();
        callbacks.onEvent({ type: "turn.started", turnId, startedAt: AT });
        callbacks.onEvent({
            type: "item.upsert",
            item: { id: `user-${turnId}`, turnId, createdAt: AT, kind: "user_message", text },
        });
    }
    async function settle() {
        await harness.namingSettled();
        await harness.lifecycle.drainSessionOutput();
    }
    /** The naming agent was asked, and has not answered. */
    async function asked() {
        while (messages.length === 0) await Bun.sleep(1);
    }
    const refOf = async (id: string) =>
        (await harness.store.getTask(taskId))?.sessions.find((ref) => ref.id === id);
    const labelOf = async (id: string) => (await refOf(id))?.label;
    /** The naming agent answers only when told to. */
    function holdAnswer(answer = "Generated") {
        let finish!: () => void;
        const finished = new Promise<void>((resolve) => (finish = resolve));
        generate = async () => {
            await finished;
            return answer;
        };
        return () => finish();
    }

    it("keeps the name for a chat whose task can't be read at the moment", async () => {
        const id = await startSdk();
        await harness.lifecycle.drainSessionOutput();
        const taskFile = join(harness.tempDir, "tasks", `${taskId}.json`);
        const whole = await readFile(taskFile, "utf-8");
        generate = async () => {
            await writeFile(taskFile, whole.slice(0, 40));
            setTimeout(() => void writeFile(taskFile, whole), 100);
            return "Fix login test";
        };
        say("The login test fails");
        await settle();
        expect(await labelOf(id)).toBe("Fix login test");
        expect(messages).toHaveLength(1);
    });

    it("keeps the name when the task becomes unreadable between finding and naming the chat", async () => {
        const id = await startSdk();
        const updateTask = harness.store.updateTask.bind(harness.store);
        const finish = holdAnswer();
        say("The login test is flaky");
        await asked();
        let failures = 0;
        harness.store.updateTask = async (...args) => {
            if (failures++ === 0) throw new Error(`Task not found: ${taskId}`);
            return updateTask(...args);
        };
        finish();
        await settle();
        expect(failures).toBeGreaterThan(1);
        expect(await labelOf(id)).toBe("Generated");
    });

    it("tells the naming agent the chat's task and project, not only the message", async () => {
        await harness.store.updateTask(taskId, { title: "Repair the login" });
        await startSdk();
        say("Do continue.");
        await settle();
        expect(prefaces).toHaveLength(1);
        expect(prefaces[0]).toContain("- Task: Repair the login\n- Project: P\n");
        expect(prefaces[0]).toContain(`- Project folder: ${harness.projectPath}\n`);
        expect(prefaces[0]).toContain("Your current folder is not the chat's project.");
    });

    it("tells the naming agent of no place for a chat outside projects", async () => {
        await harness.lifecycle.createSessionWithMeta({
            owner: { master: true },
            type: "claude",
            mode: "sdk",
        });
        say("Do continue.");
        await settle();
        expect(prefaces).toHaveLength(1);
        expect(prefaces[0]).toStartWith("Your current folder is not the chat's project.");
        expect(prefaces[0]).not.toContain("- Project");
    });

    it("names it from the first message, once", async () => {
        const id = await startSdk();
        expect(await refOf(id)).toMatchObject({ label: "Claude", labelSource: "default" });
        harness.broadcasts.length = 0;
        say("  The login test fails  ");
        say("Another message");
        await settle();
        expect(await refOf(id)).toMatchObject({
            label: "Fix login test",
            labelSource: "generated",
        });
        expect(harness.broadcasts.map((event) => event.type)).toContain(MSG.TASK_UPDATED);
        say("And one more");
        await settle();
        expect(messages).toEqual(["The login test fails"]);
    });

    it("sends at most 2,000 characters", async () => {
        await startSdk();
        say("x".repeat(5_000));
        await settle();
        expect(messages[0]).toHaveLength(2_000);
    });

    it("waits for text: not a command, not an image alone", async () => {
        const id = await startSdk();
        say("/model opus");
        say("");
        await settle();
        expect(messages).toEqual([]);
        expect(await labelOf(id)).toBe("Claude");
        say("Now for real");
        await settle();
        expect(messages).toEqual(["Now for real"]);
    });

    it("takes what the user sent as it is, tags included", async () => {
        await startSdk();
        say("<skill>Why does it fail?</skill>");
        await settle();
        expect(messages).toEqual(["<skill>Why does it fail?</skill>"]);
    });

    it("never replaces a name another backend saves at the same moment", async () => {
        const id = await startSdk();
        const { store } = harness;
        const update = store.updateTask.bind(store);
        store.updateTask = async (...args: Parameters<typeof update>) => {
            store.updateTask = update;
            // Before this instance gets the lock of the task file.
            await renameElsewhere("Mine");
            return update(...args);
        };
        expect(await harness.lifecycle.applyGeneratedLabel(id, "Generated")).toBe(false);
        expect(await refOf(id)).toMatchObject({ label: "Mine", labelSource: "fixed" });
    });

    /** The owner chose this name in another backend. */
    const renameElsewhere = (label: string) =>
        harness.store.updateTask(taskId, (task) => ({
            sessions: task.sessions.map((ref) => ({ ...ref, label, labelSource: "fixed" })),
        }));

    for (const label of ["Mine", "Claude"]) {
        it(`keeps "${label}", saved by another backend while the chat closes`, async () => {
            const finish = holdAnswer();
            const id = await startSdk();
            say("Hello");
            await asked();
            const { closedChats } = harness;
            const put = closedChats.put.bind(closedChats);
            closedChats.put = async (entry) => {
                await put(entry);
                await renameElsewhere(label);
            };
            await harness.lifecycle.closeClientSession(id);
            finish();
            await settle();
            expect(closedChats.get(id)?.ref).toMatchObject({ label, labelSource: "fixed" });
        });
    }

    async function otherTask() {
        const task = await harness.store.getTask(taskId);
        const projectId = task?.projectId ?? "";
        return harness.store.createTask({ projectId, title: "Other", description: "" });
    }

    it("keeps the last of two names another backend saves while the chat moves", async () => {
        const id = await startSdk();
        const { store, lifecycle } = harness;
        const target = await otherTask();
        const move = store.moveSessionHistory.bind(store);
        store.moveSessionHistory = async (...args: Parameters<typeof move>) => {
            await move(...args);
            await renameElsewhere("First");
            const update = store.updateTask.bind(store);
            store.updateTask = async (...change: Parameters<typeof update>) => {
                const result = await update(...change);
                if (change[0] !== taskId) return result;
                // The chat has just left its old task.
                store.updateTask = update;
                await update(target.id, (task) => ({
                    sessions: task.sessions.map((ref) => ({
                        ...ref,
                        label: "Final",
                        labelSource: "fixed" as const,
                    })),
                }));
                return result;
            };
        };
        await lifecycle.moveSession(id, { taskId: target.id });
        expect((await store.getTask(target.id))?.sessions).toMatchObject([{ id, label: "Final" }]);
    });

    it("renames a chat that another backend moves at the same moment", async () => {
        const id = await startSdk();
        const { store, lifecycle } = harness;
        const target = await otherTask();
        const update = store.updateTask.bind(store);
        store.updateTask = async (...args: Parameters<typeof update>) => {
            store.updateTask = update;
            const { sessions = [] } = (await store.getTask(taskId)) ?? {};
            await update(target.id, { sessions });
            await update(taskId, { sessions: [] });
            return update(...args);
        };
        expect(await lifecycle.renameSession(id, "Mine")).toBe(true);
        expect((await store.getTask(target.id))?.sessions).toMatchObject([{ id, label: "Mine" }]);
    });

    it("keeps a name another backend saves while the chat moves", async () => {
        const id = await startSdk();
        const { store, lifecycle } = harness;
        const target = await otherTask();
        const move = store.moveSessionHistory.bind(store);
        store.moveSessionHistory = async (...args: Parameters<typeof move>) => {
            await move(...args);
            await renameElsewhere("Mine");
        };
        await lifecycle.moveSession(id, { taskId: target.id });
        expect((await store.getTask(target.id))?.sessions).toMatchObject([
            { id, label: "Mine", labelSource: "fixed" },
        ]);
    });

    it("finds the chat while it moves", async () => {
        const id = await startSdk();
        const { lifecycle } = harness;
        let found: ReturnType<typeof lifecycle.findChat> | undefined;
        let isFound = false;
        await lifecycle.sessionQueue.run(id, async () => {
            found = lifecycle.findChat(id);
            void found.then(() => (isFound = true));
            await Bun.sleep(20);
            expect(isFound).toBe(false);
        });
        expect((await found)?.ref.id).toBe(id);
    });

    it("leaves a given name alone, and one from before names were recorded", async () => {
        const named = await startSdk("Step 1");
        expect((await refOf(named))?.labelSource).toBe("fixed");
        say("Hello");
        await settle();

        const old = await startSdk();
        await harness.store.updateTask(taskId, (task) => ({
            sessions: task.sessions.map(({ labelSource: _source, ...ref }) => ref),
        }));
        say("Hello");
        await settle();
        expect(messages).toEqual([]);
        expect(await labelOf(named)).toBe("Step 1");
        expect(await labelOf(old)).toBe("Claude");
    });

    it("never replaces a name typed while it is generating", async () => {
        const finish = holdAnswer();
        const id = await startSdk();
        say("Hello");
        await asked();
        await harness.lifecycle.renameSession(id, "Mine");
        finish();
        await settle();
        expect(await refOf(id)).toMatchObject({ label: "Mine", labelSource: "fixed" });
    });

    it("names the history entry of a chat closed while it is generating", async () => {
        const finish = holdAnswer();
        const id = await startSdk();
        say("Hello");
        await asked();
        await harness.lifecycle.closeClientSession(id);
        expect(harness.closedChats.get(id)?.ref.label).toBe("Claude");
        harness.broadcasts.length = 0;
        finish();
        await settle();
        expect(harness.closedChats.get(id)?.ref).toMatchObject({
            label: "Generated",
            labelSource: "generated",
        });
        expect(harness.broadcasts).toEqual([
            { type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId } },
        ]);
    });

    describe("the answer", () => {
        const cases: Array<[string, string | Error, string]> = [
            ["is cleaned", '"Fix login test."\n', "Fix login test"],
            ["is one line", "\nFix login\nBecause it fails", "Fix login"],
            ["has at most 80 characters", "word ".repeat(40), "word ".repeat(16).trim()],
            ["falls back to the message when empty", ' ""\n', "Why does the login test fail"],
            ["falls back to the message when blank", '"  "', "Why does the login test fail"],
            [
                "falls back to the message when the agent fails",
                new Error("no agent"),
                "Why does the login test fail",
            ],
        ];
        for (const [name, answer, label] of cases) {
            it(name, async () => {
                generate = async () => {
                    if (answer instanceof Error) throw answer;
                    return answer;
                };
                const id = await startSdk();
                say("Why does the login test fail\non Mondays?");
                await settle();
                expect(await refOf(id)).toMatchObject({ label, labelSource: "generated" });
            });
        }

        it("cuts a long first line to 60 characters", async () => {
            generate = async () => "";
            const id = await startSdk();
            say("😀".repeat(100));
            await settle();
            expect(await labelOf(id)).toBe("😀".repeat(60));
        });
    });

    describe("a terminal chat", () => {
        it("is named from its launch prompt", async () => {
            const id = await startCli({ prompt: "Fix it" });
            await settle();
            expect(messages).toEqual(["Fix it"]);
            expect(await labelOf(id)).toBe("Fix login test");
        });

        it("is named from the message a hook reports", async () => {
            const id = await startCli();
            const launchId = harness.ptyManager.spawns[0]?.env?.TASKFLOW_LAUNCH_ID ?? "";
            const report = { launchId, nativeSessionId: id, prompt: "Typed" };
            await harness.lifecycle.reportConversation(id, report);
            await settle();
            expect(messages).toEqual(["Typed"]);
            expect(await labelOf(id)).toBe("Fix login test");
        });

        it("is named after the first message of the conversation it resumes", async () => {
            const id = await startCli();
            const launchId = harness.ptyManager.spawns[0]?.env?.TASKFLOW_LAUNCH_ID ?? "";
            nativeMessage = "The first";
            await harness.lifecycle.reportConversation(id, { launchId, nativeSessionId: "old" });
            const next = { launchId, nativeSessionId: "old", prompt: "The next" };
            await harness.lifecycle.reportConversation(id, next);
            await settle();
            expect(messages).toEqual(["The first"]);
        });

        it("reads again when it changes the conversation during a read", async () => {
            const id = await startCli();
            const launchId = harness.ptyManager.spawns[0]?.env?.TASKFLOW_LAUNCH_ID ?? "";
            const report = (nativeSessionId: string, prompt?: string) =>
                harness.lifecycle.reportConversation(id, { launchId, nativeSessionId, prompt });
            let found!: (text: string | null) => void;
            nativeMessage = new Promise((resolve) => (found = resolve));
            await report("images");
            await Bun.sleep(5);
            nativeMessage = "The first";
            await report("old");
            await report("old", "The next");
            found(null);
            await settle();
            expect(messages).toEqual(["The first"]);
        });

        it("is named from the agent's files when the agent falls silent", async () => {
            const id = await startCli();
            harness.ptyManager.spawns[0]?.onData("output", 1);
            await Bun.sleep(40);
            await settle();
            expect(messages).toEqual([]);

            nativeMessage = "Typed in the terminal";
            harness.ptyManager.spawns[0]?.onData("output", 2);
            await asked();
            await settle();
            expect(messages).toEqual(["Typed in the terminal"]);
            expect(await labelOf(id)).toBe("Fix login test");
        });

        it("is named after it was closed, and closing doesn't wait", async () => {
            const finish = holdAnswer();
            const id = await startCli();
            harness.ptyManager.write(id, "hello\r");
            nativeMessage = "hello";
            await harness.lifecycle.closeClientSession(id);
            expect(harness.closedChats.get(id)?.ref.label).toBe("Claude");
            await asked();
            finish();
            await settle();
            expect(harness.closedChats.get(id)?.ref.label).toBe("Generated");
        });
    });

    describe("while it resumes", () => {
        const addInterrupted = async (mode: "sdk" | "cli", overrides: Partial<SessionRef> = {}) => {
            const ref: SessionRef = {
                id: "s1",
                type: "claude",
                mode,
                label: "Claude",
                labelSource: "default",
                createdAt: AT,
                instance: config.instanceId,
                state: "interrupted",
                nativeSessionId: "native-1",
                cwd: harness.projectPath,
                agentOptions: { type: "claude" },
                messaged: true,
                ...overrides,
            };
            await harness.store.updateTask(taskId, { sessions: [ref] });
        };

        it("keeps a new name when an SDK chat starts", async () => {
            await addInterrupted("sdk");
            harness.driver.beforeStart = async () => {
                await harness.lifecycle.renameSession("s1", "Mine");
            };
            await harness.lifecycle.resumeSession("s1");
            expect(await refOf("s1")).toMatchObject({
                state: "live",
                label: "Mine",
                labelSource: "fixed",
            });
        });

        it("keeps a new name when publishing an SDK chat fails", async () => {
            await addInterrupted("sdk");
            harness.driver.beforeStart = async () => {
                await harness.lifecycle.renameSession("s1", "Mine");
                // The tentative ref is written, then the start turns out to be cancelled.
                const update = harness.store.updateTask.bind(harness.store);
                harness.store.updateTask = mock(async (...args: Parameters<typeof update>) => {
                    const result = await update(...args);
                    harness.store.updateTask = update;
                    harness.driver.last().callbacks.onExit(1);
                    return result;
                });
            };
            await expectRejects(harness.lifecycle.resumeSession("s1"), "exited before");
            expect(await refOf("s1")).toMatchObject({
                state: "interrupted",
                label: "Mine",
                labelSource: "fixed",
            });
        });

        for (const fails of [false, true]) {
            it(`keeps a new name when a terminal chat ${fails ? "fails to start" : "starts"}`, async () => {
                await addInterrupted("cli");
                const { ptyManager, lifecycle, store } = harness;
                const spawn = ptyManager.spawn.bind(ptyManager);
                let renamed: Promise<boolean> | undefined;
                ptyManager.spawn = (opts) => {
                    // Queued before the start publishes the chat.
                    renamed = lifecycle.renameSession("s1", "Mine");
                    const update = store.updateTask.bind(store);
                    let writes = 0;
                    store.updateTask = async (...args: Parameters<typeof update>) => {
                        const result = await update(...args);
                        // The rename is the first write, the tentative ref the second.
                        if (++writes === 2) {
                            store.updateTask = update;
                            if (fails) ptyManager.exit("s1", 1);
                        }
                        return result;
                    };
                    return spawn(opts);
                };
                const resumed = lifecycle.resumeSession("s1");
                if (fails) await expectRejects(resumed, "exited before");
                else await resumed;
                expect(await renamed).toBe(true);
                expect(await refOf("s1")).toMatchObject({
                    state: fails ? "interrupted" : "live",
                    label: "Mine",
                    labelSource: "fixed",
                });
            });
        }

        for (const earlier of ["The first", null]) {
            it(`prefers ${earlier ? "an earlier message" : "a new message over none"}`, async () => {
                await addInterrupted("cli");
                let found!: (text: string | null) => void;
                nativeMessage = new Promise((resolve) => (found = resolve));
                await harness.lifecycle.resumeSession("s1");
                const launchId = harness.ptyManager.spawns[0]?.env?.TASKFLOW_LAUNCH_ID ?? "";
                const report = { launchId, nativeSessionId: "native-1", prompt: "The next" };
                await harness.lifecycle.reportConversation("s1", report);
                found(earlier);
                await settle();
                expect(messages).toEqual([earlier ?? "The next"]);
            });
        }

        it("gets the name a restart cut off, from the first message", async () => {
            await addInterrupted("sdk");
            await harness.store.appendSdkSessionEvents(taskId, "s1", [
                JSON.stringify({
                    v: 1,
                    event: {
                        type: "item.upsert",
                        item: { id: "u1", turnId: "1", kind: "user_message", text: "The first" },
                    },
                }),
            ]);
            await harness.lifecycle.resumeSession("s1");
            await settle();
            expect(messages).toEqual(["The first"]);
            expect(await labelOf("s1")).toBe("Fix login test");
        });
    });
});
