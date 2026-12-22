import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rm } from "fs/promises";
import { ApiRouter } from "../../src/api/router";
import type { ApiRequestContext } from "../../src/api/router";
import { registerSessionRoutes } from "../../src/api/routes/session-routes";
import type { PtyManager } from "../../src/services/pty-manager";
import { createSdkSessionHarness } from "../fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

describe("POST /api/sessions/:sessionId/conversation", () => {
    let harness: Harness;
    let router: ApiRouter;
    let taskId: string;

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-conversation-route-", { history: true });
        const { store, projectPath, ptyManager, settingsStore, tray, lifecycle } = harness;
        const project = await store.addProject({ name: "P", path: projectPath });
        taskId = (await store.createTask({ projectId: project.id, title: "T", description: "" }))
            .id;
        router = new ApiRouter();
        registerSessionRoutes({
            apiRouter: router,
            taskStore: store,
            ptyManager: ptyManager as unknown as PtyManager,
            broadcast: () => {},
            settingsStore,
            trayStateTracker: tray,
            agents: [],
            sessionLifecycle: lifecycle,
        });
    });
    afterEach(async () => {
        harness.ptyManager.releaseExits();
        harness.ptyManager.closeAll();
        await harness.lifecycle.drainSessionOutput();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    const start = () =>
        harness.lifecycle.createSession({ owner: { taskId }, type: "claude", mode: "cli" });
    /** The launch id the running agent was given. */
    const launchOf = (id: string) =>
        harness.ptyManager.spawns.filter((spawn) => spawn.id === id).at(-1)?.env
            ?.TASKFLOW_LAUNCH_ID ?? "";
    const openId = async (id: string) =>
        (await harness.store.getTask(taskId))?.sessions.find((ref) => ref.id === id)
            ?.nativeSessionId;

    async function report(
        id: string,
        launch: string,
        body: unknown,
        ctx?: ApiRequestContext,
    ): Promise<number | undefined> {
        const response = await router.handle(
            new Request(`http://localhost/api/sessions/${id}/conversation`, {
                method: "POST",
                headers: { "X-Taskflow-Launch": launch },
                body: typeof body === "string" ? body : JSON.stringify(body),
            }),
            ctx,
        );
        return response?.status;
    }
    const prompt = (session_id: string, text = "hello") => ({
        hook_event_name: "UserPromptSubmit",
        session_id,
        prompt: text,
    });

    it("follows the conversation of each message", async () => {
        const id = await start();
        expect(launchOf(id)).not.toBe("");
        expect(await report(id, launchOf(id), prompt("second"))).toBe(204);
        expect(await openId(id)).toBe("second");

        harness.broadcasts.length = 0;
        expect(await report(id, launchOf(id), prompt("second"))).toBe(204);
        expect(harness.broadcasts).toEqual([]);
    });

    it("follows a /resume, but not the empty conversation after a /clear", async () => {
        const id = await start();
        for (const source of ["startup", "clear", "compact", "fork"]) {
            const body = { hook_event_name: "SessionStart", session_id: source, source };
            expect(await report(id, launchOf(id), body)).toBe(204);
            expect(await openId(id)).toBe(id);
        }
        const resumed = { hook_event_name: "SessionStart", session_id: "old", source: "resume" };
        expect(await report(id, launchOf(id), resumed)).toBe(204);
        expect(await openId(id)).toBe("old");
    });

    it("updates the history entry of a chat that was closed meanwhile", async () => {
        const { lifecycle, closedChats, ptyManager } = harness;
        const id = await start();
        ptyManager.write(id, "hello\r");
        const launch = launchOf(id);
        await lifecycle.closeClientSession(id);
        await lifecycle.drainSessionOutput();
        expect(await report(id, launch, prompt("last"))).toBe(204);
        expect(closedChats.get(id)?.ref.nativeSessionId).toBe("last");

        // The report of the launch before the restore comes too late.
        await lifecycle.restoreClosedChat(id);
        expect(launchOf(id)).not.toBe(launch);
        expect(await report(id, launch, prompt("late"))).toBe(204);
        expect(await openId(id)).toBe("last");
    });

    it("refuses what it doesn't know, and an SDK session", async () => {
        const id = await start();
        expect(await report("missing", "launch", prompt("x"))).toBe(404);
        expect(await report(id, launchOf(id), "{")).toBe(400);
        expect(await report(id, launchOf(id), { hook_event_name: "UserPromptSubmit" })).toBe(400);
        const sdk: ApiRequestContext = { principal: "sdk-agent", sessionId: id, owner: { taskId } };
        expect(await report(id, launchOf(id), prompt("x"), sdk)).toBe(403);
        const mobile: ApiRequestContext = { principal: "mobile", mobileSessionId: "mob-1" };
        expect(await report(id, launchOf(id), prompt("x"), mobile)).toBe(403);
        expect(await openId(id)).toBe(id);
    });
});
