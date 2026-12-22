import { afterEach, beforeEach, describe, expect, it } from "bun:test";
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
