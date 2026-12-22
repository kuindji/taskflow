import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rm } from "fs/promises";
import { ApiRouter } from "../../src/api/router";
import type { ApiRequestContext } from "../../src/api/router";
import { registerSessionRoutes } from "../../src/api/routes/session-routes";
import type { PtyManager } from "../../src/services/pty-manager";
import { createSdkSessionHarness } from "../fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const SECOND = "4f1c2d3e-0000-4000-8000-000000000002";
const OLD = "4f1c2d3e-0000-4000-8000-000000000003";
const LATE = "4f1c2d3e-0000-4000-8000-000000000004";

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
        expect(await report(id, launchOf(id), prompt(SECOND))).toBe(204);
        expect(await openId(id)).toBe(SECOND);

        harness.broadcasts.length = 0;
        expect(await report(id, launchOf(id), prompt(SECOND))).toBe(204);
        expect(harness.broadcasts).toEqual([]);
    });

    it("follows a /resume, but not the empty conversation after a /clear", async () => {
        const id = await start();
        for (const source of ["startup", "clear", "compact", "fork"]) {
            const body = { hook_event_name: "SessionStart", session_id: OLD, source };
            expect(await report(id, launchOf(id), body)).toBe(204);
            expect(await openId(id)).toBe(id);
        }
        const resumed = { hook_event_name: "SessionStart", session_id: OLD, source: "resume" };
        expect(await report(id, launchOf(id), resumed)).toBe(204);
        expect(await openId(id)).toBe(OLD);
    });

    it("updates the history entry of a chat that was closed meanwhile", async () => {
        const { lifecycle, closedChats, ptyManager } = harness;
        const id = await start();
        ptyManager.write(id, "hello\r");
        const launch = launchOf(id);
        await lifecycle.closeClientSession(id);
        await lifecycle.drainSessionOutput();
        expect(await report(id, launch, prompt(SECOND))).toBe(204);
        expect(closedChats.get(id)?.ref.nativeSessionId).toBe(SECOND);

        // The report of the launch before the restore comes too late.
        await lifecycle.restoreClosedChat(id);
        expect(launchOf(id)).not.toBe(launch);
        expect(await report(id, launch, prompt(LATE))).toBe(204);
        expect(await openId(id)).toBe(SECOND);
    });

    it("ignores a report of the old launch while a restored chat starts", async () => {
        const { lifecycle, ptyManager } = harness;
        const id = await start();
        ptyManager.write(id, "hello\r");
        const launch = launchOf(id);
        await lifecycle.closeClientSession(id);
        await lifecycle.drainSessionOutput();
        lifecycle.setRecoveredSessionResumeHandler(async () => {
            expect(await report(id, launch, prompt(LATE))).toBe(204);
            return undefined;
        });
        await lifecycle.restoreClosedChat(id);
        expect(await openId(id)).toBe(id);
    });

    it("refuses what it doesn't know, and an SDK session", async () => {
        const id = await start();
        expect(await report("missing", "launch", prompt(OLD))).toBe(404);
        expect(await report(id, launchOf(id), "{")).toBe(400);
        expect(await report(id, launchOf(id), { hook_event_name: "UserPromptSubmit" })).toBe(400);
        // The id goes into the command line of a resume, and into a path.
        for (const wrong of ["", "--dangerously-skip-permissions", "../../other", `${OLD}/..`]) {
            expect(await report(id, launchOf(id), prompt(wrong))).toBe(400);
        }
        const sdk: ApiRequestContext = { principal: "sdk-agent", sessionId: id, owner: { taskId } };
        expect(await report(id, launchOf(id), prompt(OLD), sdk)).toBe(403);
        const mobile: ApiRequestContext = { principal: "mobile", mobileSessionId: "mob-1" };
        expect(await report(id, launchOf(id), prompt(OLD), mobile)).toBe(403);
        expect(await openId(id)).toBe(id);
    });
});
