import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { config } from "../../config";
import { MSG, type SessionCreateResponse, type SessionRef } from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

describe("default session mode resolution", () => {
    let h: Harness;
    let taskId: string;

    beforeEach(async () => {
        h = await createSdkSessionHarness("taskflow-session-mode-");
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        const task = await h.store.createTask({
            projectId: project.id,
            title: "Task",
            description: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        taskId = task.id;
    });

    afterEach(async () => {
        await h.sdkManager.stopAllSessions();
        h.ptyManager.closeAll();
        await rm(h.tempDir, { recursive: true, force: true });
    });

    async function createViaWs(payload: Record<string, unknown>): Promise<SessionCreateResponse> {
        return (await h.router.handle(MSG.SESSION_CREATE, {
            taskId,
            ...payload,
        })) as SessionCreateResponse;
    }

    test("settings default to CLI and reject unknown values back to CLI", async () => {
        expect((await h.settingsStore.get()).general.defaultSessionMode).toBe("cli");
        const updated = await h.settingsStore.update({
            general: { defaultSessionMode: "sdk" },
        });
        expect(updated.general.defaultSessionMode).toBe("sdk");
        const invalid = await h.settingsStore.update({
            general: { defaultSessionMode: "bogus" as unknown as "sdk" },
        });
        expect(invalid.general.defaultSessionMode).toBe("cli");
    });

    test("SDK default launches SDK-capable agents in SDK mode when mode is omitted", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        for (const type of ["claude", "codex", "opencode", "kimi", "antigravity"] as const) {
            const created = await createViaWs({ type });
            expect(created.mode).toBe("sdk");
        }
    });

    test("SDK default falls back to CLI for Pi and shells", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        expect((await createViaWs({ type: "pi" })).mode).toBe("cli");
        expect((await createViaWs({ type: "shell", shell: "/bin/sh" })).mode).toBe("cli");
    });

    test("explicit mode overrides the default either way and SDK on Pi or shell throws", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        expect((await createViaWs({ type: "claude", mode: "cli" })).mode).toBe("cli");
        await h.settingsStore.update({ general: { defaultSessionMode: "cli" } });
        expect((await createViaWs({ type: "claude" })).mode).toBe("cli");
        expect((await createViaWs({ type: "codex", mode: "sdk" })).mode).toBe("sdk");
        await expectRejects(createViaWs({ type: "pi", mode: "sdk" }), "SDK mode is not supported");
        await expectRejects(
            createViaWs({ type: "shell", shell: "/bin/sh", mode: "sdk" }),
            "SDK mode is not supported",
        );
    });

    test("Antigravity with Remote Control stays CLI under an SDK default", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        await h.settingsStore.update({ antigravity: { remoteControl: true } });
        expect((await createViaWs({ type: "antigravity" })).mode).toBe("cli");
        await h.settingsStore.update({ antigravity: { remoteControl: false } });
        expect(
            (
                await createViaWs({
                    type: "antigravity",
                    agentOptions: { type: "antigravity", remoteControl: true },
                })
            ).mode,
        ).toBe("cli");
        expect((await createViaWs({ type: "antigravity" })).mode).toBe("sdk");
    });

    test("a saved SDK item with Antigravity Remote Control falls back to CLI", async () => {
        const saved = { type: "antigravity", mode: "sdk", cliFallback: true };
        expect((await createViaWs(saved)).mode).toBe("sdk");
        const agentOptions = { type: "antigravity", remoteControl: true };
        expect((await createViaWs({ ...saved, agentOptions })).mode).toBe("cli");
        await h.settingsStore.update({ antigravity: { remoteControl: true } });
        expect((await createViaWs(saved)).mode).toBe("cli");
        const launch = { ...saved, launchId: "launch-1" };
        await createViaWs(launch);
        await expectRejects(
            createViaWs({ ...launch, cliFallback: undefined }),
            "different request",
        );
    });

    test("a phone never gets a terminal through the CLI fallback", async () => {
        h.activeMobileSessions.add("phone-1");
        await h.settingsStore.update({ antigravity: { remoteControl: true } });
        const created = (await h.router.handle(
            MSG.SESSION_CREATE,
            { taskId, type: "antigravity", mode: "sdk", cliFallback: true },
            { clientId: "c1", principal: "mobile", mobileSessionId: "phone-1" },
        )) as SessionCreateResponse;
        expect(created.mode).toBe("sdk");
    });

    test("internal callers without a WS request stay CLI under an SDK default", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        const sessionId = await h.lifecycle.createSession({ owner: { taskId }, type: "claude" });
        const task = await h.store.getTask(taskId);
        expect(task?.sessions.find((s) => s.id === sessionId)?.mode ?? "cli").toBe("cli");
    });

    test("resume keeps the saved mode and verbatim agent options after defaults change", async () => {
        await h.settingsStore.update({ general: { defaultSessionMode: "sdk" } });
        const interruptedRef: SessionRef = {
            id: "resume-cli-1",
            type: "claude",
            label: "Claude",
            createdAt: new Date().toISOString(),
            instance: config.instanceId,
            state: "interrupted",
            nativeSessionId: "native-cli-1",
            cwd: h.projectPath,
            agentOptions: { type: "claude", model: "opus" },
        };
        await h.store.updateTask(taskId, (task) => ({
            sessions: [...task.sessions, interruptedRef],
        }));
        await h.settingsStore.update({ claude: { defaultModel: "sonnet" } });

        await h.router.handle(MSG.SESSION_RESUME, { sessionId: interruptedRef.id });
        const task = await h.store.getTask(taskId);
        const resumed = task?.sessions.find((s) => s.id === interruptedRef.id);
        expect(resumed?.mode ?? "cli").toBe("cli");
        expect(resumed?.agentOptions).toEqual({ type: "claude", model: "opus" });
        expect(h.driver.instances).toHaveLength(0);
    });
});
