import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AgentType, SessionRef } from "@taskflow/shared";
import { rm } from "fs/promises";
import { config } from "../../src/config";
import { createSdkSessionHarness, NO_CONVERSATIONS } from "../fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;
type Discovery = typeof NO_CONVERSATIONS;

/** Long enough for the tracker's 20 ms of silence and the look that follows. */
const settleMs = 80;

describe("finding a terminal chat's conversation after its first message", () => {
    let harness: Harness;
    let taskId: string;
    /** Every conversation the agents have written, all in the project's folder. */
    let disk: string[];
    let looks: number;
    /** What another instance does with the launch lock. */
    let lockTaken: boolean;
    let discovery: Discovery;

    beforeEach(async () => {
        disk = [];
        looks = 0;
        lockTaken = false;
        let held = false;
        const release = async () => {
            held = false;
        };
        const lookOnce = (taken: ReadonlySet<string>) => {
            const free = disk.filter((id) => !taken.has(id));
            return free.length === 1 ? free[0] : null;
        };
        discovery = {
            acquire: async () => {
                while (held) await Bun.sleep(1);
                held = true;
                return release;
            },
            tryAcquire: async () => {
                if (held || lockTaken) return null;
                held = true;
                return release;
            },
            capture: async () => new Set(disk),
            discover: async (_type, _cwd, baseline) => lookOnce(baseline),
            find: async ({ exclude }) => {
                looks++;
                return lookOnce(exclude);
            },
        };
        harness = await createSdkSessionHarness("taskflow-late-discovery-", {
            history: true,
            nativeSessionDiscovery: discovery,
        });
        const project = await harness.store.addProject({ name: "P", path: harness.projectPath });
        taskId = (
            await harness.store.createTask({ projectId: project.id, title: "T", description: "" })
        ).id;
    });
    afterEach(async () => {
        harness.ptyManager.releaseExits();
        harness.ptyManager.closeAll();
        await harness.lifecycle.drainSessionOutput();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const start = (extra: { type?: AgentType; prompt?: string; cwd?: string } = {}) =>
        harness.lifecycle.createSession({
            owner: { taskId },
            type: "codex",
            mode: "cli",
            ...extra,
        });
    const enter = (id: string) => harness.ptyManager.write(id, "hello\r");
    /** The agent prints something and falls silent: its status goes to `attention`. */
    async function answer(id: string) {
        harness.ptyManager.spawns
            .filter((spawn) => spawn.id === id)
            .at(-1)
            ?.onData("output", 1);
        await Bun.sleep(settleMs);
        await harness.lifecycle.drainSessionOutput();
    }
    const idOf = async (id: string) =>
        (await harness.store.getTask(taskId))?.sessions.find((ref) => ref.id === id)
            ?.nativeSessionId;

    it("looks once the chat was used and the agent is done", async () => {
        const chat = await start();
        disk.push("conversation");
        await answer(chat);
        expect(looks).toBe(0);
        expect(await idOf(chat)).toBeUndefined();

        enter(chat);
        await answer(chat);
        expect(await idOf(chat)).toBe("conversation");

        await answer(chat);
        expect(looks).toBe(1);
    });

    it("looks after a launch prompt without an Enter, when the launch search found nothing", async () => {
        const chat = await start({ prompt: "Do it" });
        await Bun.sleep(1);
        expect(await idOf(chat)).toBeUndefined();
        disk.push("conversation");
        await answer(chat);
        expect(await idOf(chat)).toBe("conversation");
    });

    it("searches at launch without a prompt only for an agent that writes at launch", async () => {
        discovery.capture = async () => new Set();
        disk.push("conversation");
        const codex = await start();
        const kimi = await start({ type: "kimi" });
        await Bun.sleep(settleMs);
        await harness.lifecycle.drainSessionOutput();
        expect(await idOf(codex)).toBeUndefined();
        expect(await idOf(kimi)).toBe("conversation");
    });

    it("finds a conversation that was written while the chat was closing", async () => {
        const { ptyManager, lifecycle, closedChats } = harness;
        const chat = await start();
        enter(chat);
        ptyManager.holdExits = true;
        await lifecycle.closeClientSession(chat);
        expect(closedChats.get(chat)?.ref.nativeSessionId).toBeUndefined();
        disk.push("conversation");
        ptyManager.releaseExits();
        await lifecycle.drainSessionOutput();
        expect(closedChats.get(chat)?.ref.nativeSessionId).toBe("conversation");
    });

    it("doesn't take the conversation of a chat that ended while this one started", async () => {
        const a = await start();
        enter(a);
        discovery.capture = async () => {
            const before = new Set(disk);
            disk.push("of a");
            harness.ptyManager.exit(a, 0);
            await harness.lifecycle.drainSessionOutput();
            return before;
        };
        const b = await start({ prompt: "B" });
        await answer(b);
        expect(await idOf(b)).toBeUndefined();
    });

    it("doesn't take the conversation that another chat started with a command", async () => {
        const { ptyManager, lifecycle } = harness;
        const a = await start({ prompt: "A" });
        disk.push("first of a");
        await answer(a);
        expect(await idOf(a)).toBe("first of a");
        const b = await start();
        ptyManager.write(a, "/new\r");
        ptyManager.write(a, "hello\r");
        disk.push("second of a");
        ptyManager.write(b, "\r");
        await answer(b);
        expect(await idOf(b)).toBeUndefined();
        await lifecycle.closeClientSession(b);

        // The same after it was closed and restored.
        await lifecycle.closeClientSession(a);
        await lifecycle.drainSessionOutput();
        expect((await lifecycle.restoreClosedChat(a)).outcome).toBe("resumed");
        disk = ["first of a", "second of a"];
        const c = await start();
        ptyManager.write(a, "/new\r");
        disk.push("third of a");
        ptyManager.write(c, "\r");
        await answer(c);
        expect(await idOf(c)).toBeUndefined();
    });

    it("knows a folder by any of its paths", async () => {
        const a = await start({ cwd: `${harness.projectPath}/` });
        const b = await start();
        enter(a);
        disk.push("of a");
        harness.ptyManager.write(b, "\r");
        await answer(b);
        expect(await idOf(b)).toBeUndefined();
    });

    it("doesn't take the conversation of a headless run in the same folder", async () => {
        const chat = await start({ type: "opencode" });
        const end = harness.lifecycle.noteHeadlessRun({
            type: "opencode",
            cwd: harness.projectPath,
        });
        disk.push("commit message");
        end();
        harness.ptyManager.write(chat, "\r");
        await answer(chat);
        expect(await idOf(chat)).toBeUndefined();

        // One that ran before the chat was opened is in its baseline.
        await harness.lifecycle.closeClientSession(chat);
        await harness.lifecycle.drainSessionOutput();
        await Bun.sleep(2);
        const later = await start({ type: "opencode" });
        enter(later);
        disk.push("later");
        await answer(later);
        expect(await idOf(later)).toBe("later");
    });

    it("gives nobody the only conversation when both chats end at once", async () => {
        const a = await start({ prompt: "A" });
        const b = await start({ prompt: "B" });
        disk.push("one");
        harness.ptyManager.exit(a, 0);
        harness.ptyManager.exit(b, 0);
        await harness.lifecycle.drainSessionOutput();
        const ids = [a, b].map((id) => harness.closedChats.get(id)?.ref.nativeSessionId);
        expect(ids).toEqual([undefined, undefined]);

        // Later chats are not held up by them.
        const c = await start({ prompt: "C" });
        disk.push("two");
        await answer(c);
        expect(await idOf(c)).toBe("two");
    });

    it("gives nobody the only conversation when two chats could have written it", async () => {
        const a = await start({ prompt: "A" });
        const b = await start({ prompt: "B" });
        disk.push("one");
        await answer(a);
        await answer(b);
        expect([await idOf(a), await idOf(b)]).toEqual([undefined, undefined]);

        await harness.lifecycle.closeClientSession(a);
        expect(harness.closedChats.get(a)?.ref.nativeSessionId).toBeUndefined();
        // A is gone, but it ran at the same time.
        await answer(b);
        expect(await idOf(b)).toBeUndefined();
    });

    it("claims nothing during the launch search either, when another chat was used", async () => {
        const a = await start();
        enter(a);
        discovery.discover = async () => "one";
        const b = await start({ prompt: "B" });
        await Bun.sleep(settleMs);
        await harness.lifecycle.drainSessionOutput();
        expect(await idOf(b)).toBeUndefined();
    });

    it("gives the conversation to the chat that was used, never to the other", async () => {
        const unused = await start();
        const used = await start();
        enter(used);
        disk.push("one");
        await answer(unused);
        await answer(used);
        expect(await idOf(used)).toBe("one");
        await answer(unused);
        expect(await idOf(unused)).toBeUndefined();

        // Not after the other chat was used, closed and deleted for good, either.
        await harness.lifecycle.closeClientSession(used);
        await harness.lifecycle.deleteClosedChat(used);
        enter(unused);
        await answer(unused);
        expect(await idOf(unused)).toBeUndefined();
    });

    it("counts an unused chat of an agent that writes its conversation at launch", async () => {
        const a = await start({ type: "kimi" });
        const b = await start({ type: "kimi" });
        enter(b);
        disk.push("one");
        await answer(b);
        expect([await idOf(a), await idOf(b)]).toEqual([undefined, undefined]);
    });

    it("leaves a chat without an id when there are two conversations", async () => {
        const chat = await start();
        enter(chat);
        disk.push("one", "two");
        await answer(chat);
        expect(await idOf(chat)).toBeUndefined();
    });

    it("does not take what a closed chat holds", async () => {
        const chat = await start();
        await harness.closedChats.put({
            version: 1,
            ref: {
                id: "closed",
                type: "codex",
                label: "Closed",
                createdAt: "2026-12-20T10:00:00.000Z",
                nativeSessionId: "one",
            },
            owner: { taskId },
            closedAt: "2026-12-20T11:00:00.000Z",
        });
        enter(chat);
        disk.push("one");
        await answer(chat);
        expect(await idOf(chat)).toBeUndefined();
        disk.push("two");
        await answer(chat);
        expect(await idOf(chat)).toBe("two");
    });

    describe("next to another Taskflow instance", () => {
        const otherChat = (overrides: Partial<SessionRef> = {}): SessionRef => ({
            id: "other",
            type: "codex",
            label: "Codex",
            createdAt: "2026-12-20T10:00:00.000Z",
            instance: `${config.instanceId}-other`,
            state: "live",
            cwd: harness.projectPath,
            ...overrides,
        });
        const listOther = async (chat: string, overrides: Partial<SessionRef> = {}) => {
            const agentHomeDir = (await harness.store.getTask(taskId))?.sessions.find(
                (ref) => ref.id === chat,
            )?.agentHomeDir;
            await harness.store.updateTask(taskId, (task) => ({
                sessions: [
                    ...task.sessions.filter((ref) => ref.id !== "other"),
                    otherChat({ agentHomeDir, ...overrides }),
                ],
            }));
        };

        it("claims nothing while a chat there has no id", async () => {
            const chat = await start();
            enter(chat);
            disk.push("one");
            await listOther(chat);
            await answer(chat);
            expect(await idOf(chat)).toBeUndefined();

            await listOther(chat, { nativeSessionId: "theirs" });
            await answer(chat);
            expect(await idOf(chat)).toBe("one");
        });

        it("claims nothing while a launch there holds the lock, and looks again", async () => {
            const chat = await start();
            enter(chat);
            disk.push("one");
            lockTaken = true;
            await answer(chat);
            expect(await idOf(chat)).toBeUndefined();
            lockTaken = false;
            await answer(chat);
            expect(await idOf(chat)).toBe("one");
        });
    });

    describe("when the chat closes", () => {
        it("finds the conversation of a message sent just before", async () => {
            const chat = await start();
            enter(chat);
            disk.push("one");
            await harness.lifecycle.closeClientSession(chat);
            expect(harness.closedChats.get(chat)?.ref.nativeSessionId).toBe("one");
        });

        it("finds it when the agent exits by itself", async () => {
            const chat = await start();
            enter(chat);
            disk.push("one");
            harness.ptyManager.exit(chat, 0);
            await harness.lifecycle.drainSessionOutput();
            expect(harness.closedChats.get(chat)?.ref.nativeSessionId).toBe("one");
        });

        it("shares the lock of its own look or launch search that is still running", async () => {
            let finish!: () => void;
            const finished = new Promise<void>((resolve) => (finish = resolve));
            discovery.discover = async () => {
                await finished;
                return "one";
            };
            const chat = await start({ prompt: "Do it" });
            disk.push("one");
            await harness.lifecycle.closeClientSession(chat);
            expect(harness.closedChats.get(chat)?.ref.nativeSessionId).toBe("one");
            finish();
            await Bun.sleep(5);
            // The lock is free again.
            const release = await discovery.tryAcquire("codex");
            expect(release).not.toBeNull();
            await release?.();
        });

        it("drops the late result of a look that began before it was closed and restored", async () => {
            const chat = await start();
            enter(chat);
            let finishFirst!: () => void;
            const first = new Promise<void>((resolve) => (finishFirst = resolve));
            const find = discovery.find;
            discovery.find = async () => {
                discovery.find = find;
                await first;
                return "wrong";
            };
            await answer(chat);
            disk.push("one");
            await harness.lifecycle.closeClientSession(chat);
            await harness.lifecycle.restoreClosedChat(chat);
            expect(await idOf(chat)).toBe("one");

            finishFirst();
            await Bun.sleep(5);
            await harness.lifecycle.drainSessionOutput();
            expect(await idOf(chat)).toBe("one");
        });
    });
});
