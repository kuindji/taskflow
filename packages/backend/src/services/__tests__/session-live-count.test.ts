import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { config } from "../../config";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";
import { expectRejects } from "../../../tests/expect-rejects";

describe("countLiveSessionsByAgent", () => {
    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let projectId: string;
    let taskId: string;

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-live-count-");
        const { store, projectPath } = harness;
        projectId = (await store.addProject({ name: "proj", path: projectPath })).id;
        taskId = (await store.createTask({ projectId, title: "Task", description: "" })).id;
    });

    afterEach(async () => {
        await harness.sdkManager.stopAllSessions();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const count = () => harness.lifecycle.countLiveSessionsByAgent();

    test("counts CLI and SDK sessions of tasks, projects and Master until they end", async () => {
        const { lifecycle, ptyManager } = harness;
        expect(count()).toEqual({});
        const cli = await lifecycle.createSession({ owner: { taskId }, type: "codex" });
        const master = await lifecycle.createSession({ owner: { master: true }, type: "codex" });
        const sdk = await lifecycle.createSession({
            owner: { projectId },
            type: "claude",
            mode: "sdk",
        });
        await lifecycle.createSession({ owner: { taskId }, type: "shell", shell: "/bin/sh" });
        expect(count()).toEqual({ codex: 2, claude: 1 });

        ptyManager.close(cli);
        await lifecycle.drainSessionOutput();
        expect(count()).toEqual({ codex: 1, claude: 1 });
        await lifecycle.closeClientSession(master);
        await lifecycle.stopSession(sdk);
        expect(count()).toEqual({});
    });

    test("counts a scheduled session after its launch has finished", async () => {
        const { lifecycle, ptyManager } = harness;
        const id = await lifecycle.createSession({
            owner: { projectId },
            type: "claude",
            internal: true,
        });
        expect(count()).toEqual({ claude: 1 });
        ptyManager.close(id);
        await lifecycle.drainSessionOutput();
        expect(count()).toEqual({});
    });

    test("counts a session that is still starting, and not one that failed to", async () => {
        const { lifecycle, driver } = harness;
        const starting = Promise.withResolvers<null>();
        const fail = Promise.withResolvers<null>();
        driver.beforeStart = async () => {
            starting.resolve(null);
            await fail.promise;
            throw new Error("no driver");
        };
        const launch = lifecycle.createSession({ owner: { taskId }, type: "claude", mode: "sdk" });
        const refused = expectRejects(launch, /no driver/);
        await starting.promise;
        expect(count()).toEqual({ claude: 1 });
        fail.resolve(null);
        await refused;
        expect(count()).toEqual({});
    });

    test("counts a resumed session", async () => {
        const { lifecycle, store, ptyManager, projectPath } = harness;
        await store.updateTask(taskId, {
            sessions: [
                {
                    id: "s1",
                    type: "codex",
                    label: "Codex",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "previous-boot",
                    state: "interrupted",
                    nativeSessionId: "native",
                    cwd: projectPath,
                    agentOptions: { type: "codex" },
                },
            ],
        });
        expect(count()).toEqual({});
        await lifecycle.resumeSession("s1");
        expect(count()).toEqual({ codex: 1 });
        ptyManager.close("s1");
        await lifecycle.drainSessionOutput();
        expect(count()).toEqual({});
    });
});
